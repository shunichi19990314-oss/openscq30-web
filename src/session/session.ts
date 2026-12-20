/**
 * Connection lifecycle: transport selection, controller wiring and logging.
 */

import { PacketIo } from "../lib/packetIo";
import { toHex } from "../lib/bytes";
import type { SettingDescriptor, SettingValue } from "../lib/settings";
import {
  A3959Controller,
  type A3959SettingId,
  type CustomProfileStore,
} from "../devices/a3959/controller";
import type { A3959State } from "../devices/a3959/state";
import type { TransportConnection } from "../transport/transport";
import { openPort, requestPort, soundcoreVendorServiceUuid } from "../transport/webSerial";
import type { Translator } from "../i18n";

export type LogLevel = "debug" | "info" | "warn" | "error" | "tx" | "rx";

export interface LogEntry {
  id: number;
  time: number;
  level: LogLevel;
  message: string;
  detail?: string;
}

export type SessionStatus = "idle" | "connecting" | "connected" | "error";

export interface SessionSnapshot {
  status: SessionStatus;
  error: string | null;
  /** Non-error notices (e.g. an unexpected disconnect) shown as a toast. */
  notice: string | null;
  connectionKind: "serial" | null;
  connectionLabel: string | null;
  state: A3959State | null;
  settings: SettingDescriptor[];
  logs: LogEntry[];
  busy: boolean;
}

export interface ConnectSerialOptions {
  /** Extra non standard Bluetooth service class IDs to allow in the chooser. */
  customUuids?: string[];
  /** Also offer devices that only expose the standard SPP service. */
  includeSpp?: boolean;
}

/** Settings that can be captured into a quick preset. */
export const PRESETTABLE_SETTING_IDS: readonly string[] = [
  "ambientSoundMode",
  "noiseCancelingMode",
  "manualNoiseCanceling",
  "multiSceneNoiseCanceling",
  "windNoiseSuppression",
  "adaptiveNoiseCancelingSensitivityLevel",
  "presetEqualizerProfile",
  "customEqualizerProfile",
  "volumeAdjustments",
  "leftSinglePress",
  "rightSinglePress",
  "leftDoublePress",
  "rightDoublePress",
  "leftTriplePress",
  "rightTriplePress",
  "leftLongPress",
  "rightLongPress",
  "normalModeInCycle",
  "transparencyModeInCycle",
  "noiseCancelingModeInCycle",
  "surroundSound",
  "autoPowerOff",
  "touchTone",
  "lowBatteryPrompt",
  "gamingMode",
];

/** Converts a rendered setting back into a value that can be applied later. */
export function settingToValue(descriptor: SettingDescriptor): SettingValue | null {
  switch (descriptor.setting.kind) {
    case "toggle":
      return { type: "bool", value: descriptor.setting.value };
    case "select":
    case "optionalSelect":
    case "modifiableSelect":
      return { type: "string", value: descriptor.setting.select.value };
    case "range":
      return { type: "number", value: descriptor.setting.value };
    case "equalizer":
      return { type: "numbers", value: descriptor.setting.value };
    default:
      return null;
  }
}

export interface QuickPresetValue {
  id: string;
  value: SettingValue;
}

/**
 * Drops entries that would fight each other when applied as one batch. A built-in equalizer
 * preset and the raw band values describe the same state, but applying the bands after the preset
 * switches the device to the custom preset, so the bands only belong in the preset when no
 * built-in preset is selected (i.e. the current equalizer really is custom).
 */
export function normalizeQuickPresetValues(values: QuickPresetValue[]): QuickPresetValue[] {
  const preset = values.find((entry) => entry.id === "presetEqualizerProfile");
  const hasBuiltInPreset =
    preset !== undefined && preset.value.type === "string" && preset.value.value !== null;
  if (!hasBuiltInPreset) return values;
  return values.filter((entry) => entry.id !== "volumeAdjustments");
}

/** Captures the presettable settings from the current descriptors for a quick preset. */
export function captureQuickPresetValues(descriptors: SettingDescriptor[]): QuickPresetValue[] {
  const captured: QuickPresetValue[] = [];
  for (const descriptor of descriptors) {
    if (!PRESETTABLE_SETTING_IDS.includes(descriptor.id)) continue;
    const value = settingToValue(descriptor);
    if (!value) continue;
    // A null select means "custom" for the equalizer profiles, which the band values already
    // capture; storing it would switch the device to custom on apply. For optional selects
    // (button actions) null is the real "disabled" value and must be kept, or a disabled
    // button could never be restored.
    if (
      value.type === "string" &&
      value.value === null &&
      descriptor.setting.kind !== "optionalSelect"
    ) {
      continue;
    }
    captured.push({ id: descriptor.id, value });
  }
  return normalizeQuickPresetValues(captured);
}

export interface SessionOptions {
  profiles: CustomProfileStore;
  t: Translator;
  maxLogs?: number;
}

export class Session {
  private snapshot: SessionSnapshot = {
    status: "idle",
    error: null,
    notice: null,
    connectionKind: null,
    connectionLabel: null,
    state: null,
    settings: [],
    logs: [],
    busy: false,
  };
  private readonly listeners = new Set<(snapshot: SessionSnapshot) => void>();
  private controller: A3959Controller | null = null;
  private packetIo: PacketIo | null = null;
  private connection: TransportConnection | null = null;
  private logCounter = 0;
  private intentionalDisconnect = false;
  /** Number of in-flight setting changes, so overlapping requests cannot clear `busy` early. */
  private busyCount = 0;
  private unsubscribeController: (() => void) | null = null;
  private unsubscribeSettings: (() => void) | null = null;

  constructor(private readonly options: SessionOptions) {}

  getSnapshot(): SessionSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: SessionSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(patch: Partial<SessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener(this.snapshot);
  }

  log(level: LogLevel, message: string, detail?: string): void {
    const maxLogs = this.options.maxLogs ?? 300;
    const entry: LogEntry = { id: this.logCounter++, time: Date.now(), level, message, detail };
    const logs = [...this.snapshot.logs, entry];
    this.update({ logs: logs.length > maxLogs ? logs.slice(logs.length - maxLogs) : logs });
  }

  clearLog(): void {
    this.update({ logs: [] });
  }

  /** Re-renders setting labels, e.g. after a language change. */
  refreshLabels(): void {
    if (!this.controller) return;
    this.update({ settings: this.controller.getSettings(), state: this.controller.getState() });
  }

  /** Opens the browser's port chooser and connects. Must be called from a user gesture. */
  async connectSerial(options: ConnectSerialOptions = {}): Promise<void> {
    let port: SerialPort;
    try {
      port = await requestPort({
        customUuids: options.customUuids,
        includeSpp: options.includeSpp,
      });
    } catch (error) {
      // Dismissing the chooser is not an error worth showing; anything else is.
      if (!isChooserCancellation(error)) this.recordConnectError(error);
      throw error;
    }
    await this.connectToPort(port);
  }

  /** Connects to an already granted port (no chooser). */
  async connectToPort(port: SerialPort): Promise<void> {
    let connection: TransportConnection & { name: string };
    try {
      connection = await openPort(port);
    } catch (error) {
      // Opening can fail before `start` runs (port busy, device gone); record it here or the
      // connect action looks like it did nothing.
      this.recordConnectError(error);
      throw error;
    }
    try {
      await this.connectWith(connection, connection.name);
    } catch (error) {
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private recordConnectError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.log("error", message);
    this.update({
      status: "error",
      error: this.options.t("error-connect", { message }),
      state: null,
      settings: [],
    });
  }

  /**
   * Connects over any transport. Tests inject a fake connection here; the app itself only uses the
   * Web Serial entry points above.
   */
  async connectWith(connection: TransportConnection, label: string): Promise<void> {
    await this.start(connection, "serial", label);
  }

  private async start(
    connection: TransportConnection,
    kind: "serial",
    label: string,
  ): Promise<void> {
    await this.disconnect();
    this.update({ status: "connecting", error: null, connectionKind: kind, connectionLabel: label });
    this.log("info", `${this.options.t("connecting")} (${label})`);

    connection.setDisconnectHandler((reason) => {
      this.log(
        "warn",
        `disconnected: ${reason instanceof Error ? reason.message : String(reason ?? "")}`,
      );
      // Await teardown before flipping the status, so a reconnect cannot race with it.
      void this.teardown().then(() => {
        if (this.intentionalDisconnect) {
          this.intentionalDisconnect = false;
        }
        this.busyCount = 0;
        this.update({
          status: "idle",
          connectionKind: null,
          connectionLabel: null,
          state: null,
          settings: [],
          busy: false,
          notice: this.options.t("disconnected-notice"),
        });
      });
    });

    const packetIo = new PacketIo(connection, "suffix", {
      onLog: (level, message, data) =>
        this.log(level, message, data === undefined ? undefined : formatLogData(data)),
      onPacket: (direction, bytes) => this.log(direction, describePacket(direction, bytes), toHex(bytes)),
    });
    this.packetIo = packetIo;
    this.connection = connection;

    try {
      const controller = await A3959Controller.connect({
        packetIo,
        profiles: this.options.profiles,
        t: this.options.t,
        onLog: (level, message, data) =>
          this.log(level, message, data === undefined ? undefined : formatLogData(data)),
      });
      this.controller = controller;
      this.unsubscribeController = controller.subscribe((state) => {
        this.update({ state, settings: controller.getSettings() });
      });
      this.unsubscribeSettings = controller.subscribeToSettingsChange(() => {
        this.update({ settings: controller.getSettings() });
      });
      this.update({
        status: "connected",
        state: controller.getState(),
        settings: controller.getSettings(),
        error: null,
      });
      this.log("info", this.options.t("state-updated"));
    } catch (error) {
      await packetIo.close();
      this.packetIo = null;
      this.connection = null;
      this.recordConnectError(error);
      throw error;
    }
  }

  private async teardown(): Promise<void> {
    this.unsubscribeController?.();
    this.unsubscribeSettings?.();
    this.unsubscribeController = null;
    this.unsubscribeSettings = null;
    await this.controller?.close();
    this.controller = null;
    await this.packetIo?.close();
    this.packetIo = null;
    this.connection = null;
  }

  async disconnect(): Promise<void> {
    if (!this.controller && !this.packetIo && !this.connection) {
      this.update({ status: "idle", connectionKind: null, connectionLabel: null, notice: null });
      return;
    }
    // An explicit disconnect must not raise the "unexpectedly disconnected" notice.
    this.intentionalDisconnect = true;
    await this.teardown();
    this.update({
      status: "idle",
      connectionKind: null,
      connectionLabel: null,
      state: null,
      settings: [],
      error: null,
      notice: null,
    });
  }

  private requireController(): A3959Controller {
    if (!this.controller) throw new Error("not connected");
    return this.controller;
  }

  private beginBusy(): void {
    this.busyCount += 1;
    this.update({ busy: true });
  }

  private endBusy(): void {
    this.busyCount = Math.max(0, this.busyCount - 1);
    if (this.busyCount === 0) this.update({ busy: false });
  }

  async applySetting(id: A3959SettingId, value: SettingValue): Promise<void> {
    const controller = this.requireController();
    this.beginBusy();
    this.log("debug", `set ${id}`, formatSettingValue(value));
    try {
      await controller.setValue(id, value);
      this.update({ state: controller.getState(), settings: controller.getSettings(), error: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log("error", message);
      this.update({ error: this.options.t("error-setting", { message }) });
      throw error;
    } finally {
      this.endBusy();
    }
  }

  async applyBatch(values: Array<[A3959SettingId, SettingValue]>): Promise<void> {
    const controller = this.requireController();
    this.beginBusy();
    this.log("debug", `set ${values.length} setting(s)`);
    try {
      await controller.setValues(values);
      this.update({ state: controller.getState(), settings: controller.getSettings(), error: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log("error", message);
      this.update({ error: this.options.t("error-setting", { message }) });
      throw error;
    } finally {
      this.endBusy();
    }
  }

  async refresh(): Promise<void> {
    const controller = this.requireController();
    this.beginBusy();
    try {
      await controller.refresh();
      this.update({ state: controller.getState(), settings: controller.getSettings() });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log("error", message);
      this.update({ error: this.options.t("error-setting", { message }) });
      throw error;
    } finally {
      this.endBusy();
    }
  }

}

/** True when the user simply dismissed the port chooser (or an abort signal fired). */
function isChooserCancellation(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "NotFoundError" || error.name === "AbortError")
  );
}

function describePacket(direction: "tx" | "rx", bytes: Uint8Array): string {
  if (bytes.length < 7) return `${direction} (${bytes.length} bytes)`;
  const command = `${bytes[5].toString(16).padStart(2, "0")} ${bytes[6].toString(16).padStart(2, "0")}`;
  return `${direction} command 0x${command} (${bytes.length} bytes)`;
}

function formatLogData(data: unknown): string {
  if (data instanceof Uint8Array) return toHex(data);
  if (Array.isArray(data)) return data.join(", ");
  if (typeof data === "string") return data;
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
}

function formatSettingValue(value: SettingValue): string {
  switch (value.type) {
    case "bool":
      return String(value.value);
    case "string":
      return value.value ?? "none";
    case "number":
      return String(value.value);
    case "numbers":
      return `[${value.value.join(", ")}]`;
    case "strings":
      return `[${value.value.join(", ")}]`;
    case "action":
      return "action";
    case "add":
      return `add ${value.name}`;
    case "remove":
      return `remove ${value.name}`;
  }
}

/**
 * Soundcore's vendor RFCOMM service UUID has a device specific suffix: the Motion+ (A3116) uses
 * `...d6832e7b3116`, i.e. `b` followed by the model number. The same pattern is assumed for other
 * models, and users can add UUIDs by hand when a device turns out to use something else.
 */
export function vendorUuidCandidates(model: string): string[] {
  return [soundcoreVendorServiceUuid(model)];
}

/**
 * Regression tests for bugs found while reviewing the port.
 */

import { describe, expect, it } from "vitest";

import { PacketIo } from "../src/lib/packetIo";
import { createPacket, encodePacket, takePacket, type Packet } from "../src/lib/packet";
import { StubConnection } from "./support/stub";
import type { TransportConnection } from "../src/transport/transport";
import {
  Session,
  captureQuickPresetValues,
  normalizeQuickPresetValues,
} from "../src/session/session";
import type { SettingDescriptor } from "../src/lib/settings";
import { A3959Controller, type CustomProfileStore } from "../src/devices/a3959/controller";
import { FakeA3959Device } from "./support/fakeDevice";
import { migrationValue } from "../src/lib/migration";
import {
  planSoundModesMigration,
  soundModesToMigrationState,
  type A3959SoundModes,
} from "../src/devices/a3959/soundModes";

const settle = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label}: still pending after ${ms}ms`)), ms)),
  ]);
}

function memoryProfileStore(): CustomProfileStore {
  const profiles: Array<{ name: string; volumeAdjustments: number[] }> = [];
  const listeners = new Set<() => void>();
  const notify = (): void => listeners.forEach((listener) => listener());
  return {
    list: () => profiles,
    upsert: (name, volumeAdjustments) => {
      const existing = profiles.find((profile) => profile.name === name);
      if (existing) existing.volumeAdjustments = volumeAdjustments;
      else profiles.push({ name, volumeAdjustments });
      notify();
    },
    remove: (name) => {
      const index = profiles.findIndex((profile) => profile.name === name);
      if (index >= 0) profiles.splice(index, 1);
      notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

describe("PacketIo.close", () => {
  it("rejects in-flight requests instead of hanging forever", async () => {
    const connection = new StubConnection({ ackUnscripted: false });
    const io = new PacketIo(connection, "suffix", { baseTimeoutMs: 5000 });
    const pending = io.sendWithResponse(createPacket([0x01, 0x01]));
    await settle(10);
    await io.close();
    await expect(withTimeout(pending, 500, "in-flight request")).rejects.toThrow(/closed/i);
  });

  it("lets later operations fail fast rather than queueing behind a dead request", async () => {
    const connection = new StubConnection({ ackUnscripted: false });
    const io = new PacketIo(connection, "suffix", { baseTimeoutMs: 5000 });
    const first = io.sendWithResponse(createPacket([0x01, 0x01]));
    await settle(10);
    await io.close();
    await expect(first).rejects.toBeDefined();
    await expect(
      withTimeout(io.sendWithResponse(createPacket([0x01, 0x02])), 500, "second request"),
    ).rejects.toThrow(/closed/i);
  });
});

describe("packet length sanity", () => {
  it("rejects an absurd declared length instead of buffering forever", () => {
    // A header claiming a 65535 byte body would otherwise make the receive buffer grow without
    // bound when a device sends garbage.
    const garbage = Uint8Array.from([
      0x09, 0xff, 0x00, 0x00, 0x01, // direction
      0x01, 0x01, // command
      0xff, 0xff, // length = 65535
      0x00,
    ]);
    expect(takePacket("inbound", garbage).kind).toBe("error");
  });

  it("still accepts a packet of realistic size", () => {
    const packet = createPacket([0x01, 0x01], new Uint8Array(200));
    expect(takePacket("inbound", encodePacket("inbound", packet)).kind).toBe("packet");
  });
});

describe("parser robustness", () => {
  it("survives a flood of random garbage and still recovers", async () => {
    const connection = new StubConnection({ ackUnscripted: false });
    const io = new PacketIo(connection);
    let unsolicited = 0;
    io.onUnsolicitedPacket(() => {
      unsolicited += 1;
    });

    const pending = io.sendWithResponse(createPacket([0x01, 0x01]));
    // Let the request be written and its response waiter registered first.
    await settle(0);

    // Deterministic pseudo random bytes, sent one at a time like a fragmented stream.
    let seed = 12345;
    const nextByte = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed & 0xff;
    };
    for (let i = 0; i < 5000; i++) {
      connection.deliverGarbage(Uint8Array.of(nextByte()));
    }

    connection.sendInbound(createPacket([0x01, 0x01]));
    const response = await withTimeout(pending, 1000, "recovery after garbage");
    expect(response.command).toEqual([0x01, 0x01]);
    expect(unsolicited).toBeGreaterThanOrEqual(0);
    await io.close();
  });

  it("does not grow the buffer when a huge length is declared", () => {
    const partial = Uint8Array.from([0x09, 0xff, 0x00, 0x00, 0x01, 0x01, 0x01, 0xff, 0xff]);
    expect(takePacket("inbound", partial).kind).toBe("error");
  });
});

describe("sound mode migration planner", () => {
  const base: A3959SoundModes = {
    ambientSoundMode: "noiseCanceling",
    noiseCancelingMode: "manual",
    adaptiveNoiseCanceling: 3,
    manualNoiseCanceling: 3,
    multiSceneAnc: "outdoor",
    windNoise: { isSuppressionEnabled: true, isDetected: false },
    noiseCancelingAdaptiveSensitivityLevel: 5,
  };

  const cases: Array<[string, Partial<A3959SoundModes>]> = [
    ["manual level while in manual mode", { manualNoiseCanceling: 5 }],
    ["manual level while in adaptive mode", { noiseCancelingMode: "adaptive", manualNoiseCanceling: 1 }],
    ["multi scene while in manual mode", { multiSceneAnc: "indoor" }],
    ["adaptive level", { noiseCancelingMode: "adaptive", adaptiveNoiseCanceling: 5 }],
    ["to normal mode", { ambientSoundMode: "normal" }],
    ["to transparency", { ambientSoundMode: "transparency" }],
    ["wind noise in normal mode", { ambientSoundMode: "normal", windNoise: { isSuppressionEnabled: false, isDetected: false } }],
    ["everything at once", {
      ambientSoundMode: "transparency",
      noiseCancelingMode: "multiScene",
      manualNoiseCanceling: 2,
      adaptiveNoiseCanceling: 4,
      multiSceneAnc: "transport",
      windNoise: { isSuppressionEnabled: false, isDetected: false },
      noiseCancelingAdaptiveSensitivityLevel: 9,
    }],
  ];

  it.each(cases)("%s produces a valid path", (_name, changes) => {
    const target = { ...base, ...changes };
    const path = planSoundModesMigration(base, target);
    expect(path.length).toBeGreaterThan(0);

    let current = soundModesToMigrationState(base);
    for (const step of path) {
      const next = soundModesToMigrationState(step);
      const changedIndices = next
        .map((_, index) => index)
        .filter((index) => JSON.stringify(next[index]) !== JSON.stringify(current[index]));

      // Each step changes exactly one field...
      expect(changedIndices, `step changes ${changedIndices.length} fields`).toHaveLength(1);
      // ...and that field is allowed to change given the previous state, i.e. its parent
      // requirement is satisfied. Values may legitimately differ from the target: the planner
      // routes through intermediate parent values to unlock other fields.
      const index = changedIndices[0];
      const requirement = requirements()[index];
      if (requirement) {
        const parentValue = current[requirement.index];
        expect(
          requirement.values.some(
            (value) => JSON.stringify(value) === JSON.stringify(parentValue),
          ),
          `field ${index} changed while its parent requirement was not met`,
        ).toBe(true);
      }
      current = next;
    }
    expect(JSON.stringify(current)).toBe(JSON.stringify(soundModesToMigrationState(target)));
  });

  it("returns an empty path when nothing changes", () => {
    expect(planSoundModesMigration(base, { ...base })).toEqual([]);
  });
});

/** The planner requirements, duplicated here so the checks do not reuse planner internals. */
function requirements(): Array<{ index: number; values: ReturnType<typeof migrationValue>[] } | null> {
  return [
    null,
    { index: 0, values: [migrationValue(0, "noiseCanceling")] },
    { index: 1, values: [migrationValue(1, "adaptive")] },
    { index: 1, values: [migrationValue(1, "manual")] },
    { index: 1, values: [migrationValue(1, "multiScene")] },
    {
      index: 0,
      values: [migrationValue(0, "noiseCanceling"), migrationValue(0, "transparency")],
    },
    null,
  ];
}

describe("controller parity", () => {
  it("does not send equalizer packets while TWS is disconnected", async () => {
    const device = new FakeA3959Device({ latencyMs: 5 });
    device.mutate((state) => {
      state.twsStatus = { hostDevice: "left", isConnected: false };
    }, false);
    const io = new PacketIo(device);
    const controller = await A3959Controller.connect({
      packetIo: io,
      profiles: memoryProfileStore(),
      t: (key) => key,
    });
    device.received.length = 0;
    await controller.setValue("volumeAdjustments", {
      type: "numbers",
      value: [10, 10, 10, 10, 10, 10, 10, 10],
    });
    await settle();
    expect(device.received.filter((packet) => packet.command[1] === 0x83)).toHaveLength(0);
    await controller.close();
    await io.close();
  });

  it("clears the dual connection device list when dual connections is disabled", async () => {
    const device = new FakeA3959Device({ latencyMs: 5 });
    const io = new PacketIo(device);
    const controller = await A3959Controller.connect({
      packetIo: io,
      profiles: memoryProfileStore(),
      t: (key) => key,
    });
    expect(controller.getState().dualConnections.devices.length).toBeGreaterThan(0);

    // The device turns dual connections off and reports a state update with no devices.
    device.mutate((state) => {
      state.dualConnectionsEnabled = false;
    });
    await settle();
    await controller.refresh();
    expect(controller.getState().dualConnections.devices).toEqual([]);
    await controller.close();
    await io.close();
  });
});

describe("multi response in a single chunk", () => {
  it("collects every response that arrives in one chunk", async () => {
    // The device answers a multi response request with several packets; they can share one
    // RFCOMM chunk. Waiters must all be registered before dispatch starts, or every packet
    // after the first falls through to the unsolicited handlers and is lost.
    const command: [number, number] = [0x01, 0x0d];
    const replies = [1, 2, 3].map((index) => createPacket(command, Uint8Array.of(index)));
    let readHandler: ((data: Uint8Array) => void) | null = null;
    const connection: TransportConnection = {
      name: "chunky",
      write: async () => {
        const chunk = new Uint8Array(
          replies.flatMap((packet) => Array.from(encodePacket("inbound", packet))),
        );
        readHandler?.(chunk);
      },
      setReadHandler: (handler) => {
        readHandler = handler;
      },
      setDisconnectHandler: () => undefined,
      close: async () => undefined,
    };
    const io = new PacketIo(connection, "suffix", { multiResponseTimeoutMs: 200 });
    const received: number[] = [];
    await io.sendWithMultiResponse(
      createPacket(command),
      (packet: Packet) => {
        received.push(packet.body[0]);
        return received.length < 3;
      },
      10,
    );
    expect(received).toEqual([1, 2, 3]);
    await io.close();
  });
});

describe("slow writes", () => {
  it("does not reject the response promise before it is awaited", async () => {
    // The response timeout must start after the write completes. If it starts before, a write
    // slower than the timeout rejects a promise nobody is awaiting yet (unhandled rejection),
    // and the retry then waits for a response that may already have arrived.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let readHandler: ((data: Uint8Array) => void) | null = null;
      const connection: TransportConnection = {
        name: "slow",
        write: async (data) => {
          await settle(150);
          const result = takePacket("outbound", data);
          if (result.kind === "packet") {
            readHandler?.(encodePacket("inbound", createPacket(result.packet.command)));
          }
        },
        setReadHandler: (handler) => {
          readHandler = handler;
        },
        setDisconnectHandler: () => undefined,
        close: async () => undefined,
      };
      const io = new PacketIo(connection, "suffix", { baseTimeoutMs: 50, retries: 1 });
      const response = await withTimeout(
        io.sendWithResponse(createPacket([0x01, 0x01])),
        1000,
        "slow write response",
      );
      expect(response.command).toEqual([0x01, 0x01]);
      await settle(50);
      expect(unhandled).toEqual([]);
      await io.close();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("quick preset capture", () => {
  const descriptor = (
    id: string,
    setting: SettingDescriptor["setting"],
  ): SettingDescriptor => ({ id, category: "equalizer", setting });

  it("keeps a built-in equalizer preset without the band values", () => {
    const captured = captureQuickPresetValues([
      descriptor("presetEqualizerProfile", {
        kind: "select",
        select: { options: [{ value: "Rock", label: "Rock" }], value: "Rock" },
      }),
      descriptor("volumeAdjustments", {
        kind: "equalizer",
        bandHz: [100],
        min: -6,
        max: 6,
        fractionDigits: 1,
        value: [10],
        readOnly: false,
      }),
    ]);
    // Applying the bands after the preset would switch the device to the custom preset.
    expect(captured).toEqual([
      { id: "presetEqualizerProfile", value: { type: "string", value: "Rock" } },
    ]);
  });

  it("keeps the band values when the equalizer is custom", () => {
    const captured = captureQuickPresetValues([
      descriptor("presetEqualizerProfile", {
        kind: "select",
        select: { options: [{ value: "Rock", label: "Rock" }], value: null },
      }),
      descriptor("volumeAdjustments", {
        kind: "equalizer",
        bandHz: [100],
        min: -6,
        max: 6,
        fractionDigits: 1,
        value: [10],
        readOnly: false,
      }),
    ]);
    expect(captured).toEqual([
      { id: "volumeAdjustments", value: { type: "numbers", value: [10] } },
    ]);
  });

  it("captures a disabled button so it can be restored", () => {
    const captured = captureQuickPresetValues([
      descriptor("leftSinglePress", {
        kind: "optionalSelect",
        select: { options: [{ value: "VolumeUp", label: "Volume up" }], value: null },
      }),
    ]);
    expect(captured).toEqual([
      { id: "leftSinglePress", value: { type: "string", value: null } },
    ]);
  });

  it("normalizes presets saved before the capture fix", () => {
    const normalized = normalizeQuickPresetValues([
      { id: "presetEqualizerProfile", value: { type: "string", value: "Rock" } },
      { id: "volumeAdjustments", value: { type: "numbers", value: [10] } },
      { id: "touchTone", value: { type: "bool", value: true } },
    ]);
    expect(normalized.map((entry) => entry.id)).toEqual(["presetEqualizerProfile", "touchTone"]);
  });
});

describe("connect errors", () => {
  it("records a port-open failure in the session snapshot", async () => {
    const session = new Session({
      profiles: memoryProfileStore(),
      t: (key, params) => `${key}:${params?.message ?? ""}`,
    });
    const port = {
      open: async () => {
        throw new Error("port is busy");
      },
      getInfo: () => ({}),
    } as unknown as SerialPort;
    await expect(session.connectToPort(port)).rejects.toThrow("port is busy");
    const snapshot = session.getSnapshot();
    expect(snapshot.status).toBe("error");
    expect(snapshot.error).toContain("port is busy");
  });
});

describe("device notifications during a setting change", () => {
  it("does not undo a change the device reported while waiting for an ACK", async () => {
    const device = new FakeA3959Device({ latencyMs: 50 });
    const io = new PacketIo(device);
    const controller = await A3959Controller.connect({
      packetIo: io,
      profiles: memoryProfileStore(),
      t: (key) => key,
    });
    expect(controller.getState().gamingMode).toBe(false);
    device.received.length = 0;

    // Change surround sound; while its ACK is in flight, the device reports gaming mode on
    // (e.g. toggled from a button). The batch did not touch gaming mode, so it must not send
    // a command turning it back off.
    const pending = controller.setValue("surroundSound", { type: "bool", value: true });
    // After the fake device's post-write state push (30ms), before the ACK (50ms).
    await settle(40);
    device.mutate((state) => {
      state.gamingMode = true;
    });
    await pending;
    await settle(80);

    expect(controller.getState().gamingMode).toBe(true);
    const gamingCommands = device.received.filter(
      (packet) => packet.command[0] === 0x01 && packet.command[1] === 0x87,
    );
    expect(gamingCommands).toHaveLength(0);
    await controller.close();
    await io.close();
  });
});

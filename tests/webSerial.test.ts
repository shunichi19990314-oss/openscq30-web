/**
 * Web Serial transport tests, using a fake SerialPort. `navigator.serial` is stubbed so the module
 * can be exercised in Node.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  A3959_VENDOR_SERVICE_UUID,
  SPP_SERVICE_UUID,
  buildPortRequestOptions,
  isSupportedPort,
  openPort,
  portLabel,
  soundcoreVendorServiceUuid,
} from "../src/transport/webSerial";
import { PacketIo } from "../src/lib/packetIo";
import { createPacket, encodePacket } from "../src/lib/packet";

class FakeSerialPort {
  readonly written: Uint8Array[] = [];
  opened = false;
  closed = false;
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;

  constructor(private readonly info: Record<string, unknown> = {}) {
    this.readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => {
        this.written.push(new Uint8Array(chunk));
      },
    });
  }

  getInfo(): Record<string, unknown> {
    return this.info;
  }

  async open(): Promise<void> {
    if (this.opened) throw new Error("already open");
    this.opened = true;
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  async forget(): Promise<void> {
    // not used
  }

  /** Emits bytes as if the device had sent them. */
  emit(bytes: Uint8Array): void {
    this.controller?.enqueue(bytes);
  }

  getSignals(): unknown {
    return null;
  }
}

let originalNavigator: unknown;

beforeAll(() => {
  originalNavigator = (globalThis as Record<string, unknown>).navigator;
  const listeners: Array<(event: unknown) => void> = [];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: {
      serial: {
        addEventListener: (_type: string, listener: (event: unknown) => void) => {
          listeners.push(listener);
        },
        removeEventListener: (_type: string, listener: (event: unknown) => void) => {
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        },
        getPorts: async () => [],
      },
    },
  });
});

afterAll(() => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    writable: true,
    value: originalNavigator,
  });
});

const settle = (ms = 20): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("openPort", () => {
  it("does not drop bytes that arrive before the read handler is registered", async () => {
    const port = new FakeSerialPort();
    const connection = await openPort(port as unknown as SerialPort);

    // Devices can push data as soon as the RFCOMM channel opens, which happens before PacketIo
    // gets a chance to register its handler.
    port.emit(Uint8Array.from([1, 2, 3]));
    await settle();

    const received: number[][] = [];
    connection.setReadHandler((data) => received.push(Array.from(data)));
    expect(received).toEqual([[1, 2, 3]]);

    port.emit(Uint8Array.from([4, 5]));
    await settle();
    expect(received).toEqual([[1, 2, 3], [4, 5]]);

    await connection.close();
    expect(port.closed).toBe(true);
  });

  it("feeds a reassembled packet to the packet io", async () => {
    const port = new FakeSerialPort();
    const connection = await openPort(port as unknown as SerialPort);
    const io = new PacketIo(connection);
    const unsolicited: string[] = [];
    io.onUnsolicitedPacket((packet) => unsolicited.push(packet.command.join(",")));

    const request = io.sendWithResponse(createPacket([0x01, 0x01]));
    await settle();
    expect(port.written).toHaveLength(1);

    // The device replies with the answer split across two chunks.
    const ack = encodePacket("inbound", createPacket([0x01, 0x01]));
    port.emit(ack.subarray(0, 4));
    await settle();
    port.emit(ack.subarray(4));
    const response = await request;
    expect(response.command).toEqual([0x01, 0x01]);

    await io.close();
  });

  it("reports a disconnection", async () => {
    const port = new FakeSerialPort();
    const connection = await openPort(port as unknown as SerialPort);
    let reason: unknown = "not called";
    connection.setDisconnectHandler((value) => {
      reason = value;
    });
    // The read loop ends when the stream is closed by the device.
    (port as unknown as { controller: ReadableStreamDefaultController<Uint8Array> }).controller.close();
    await settle();
    expect(reason).not.toBe("not called");
    await connection.close();
  });

  it("releases the writer and port after an unexpected disconnect", async () => {
    const port = new FakeSerialPort();
    const connection = await openPort(port as unknown as SerialPort);
    await connection.write(Uint8Array.from([1]));
    expect(port.writable.locked).toBe(true);
    // The device goes away: the readable stream ends without close() being called first.
    (port as unknown as { controller: ReadableStreamDefaultController<Uint8Array> }).controller.close();
    await settle(50);
    // Everything must be released so the same port can be reopened on reconnect.
    expect(port.closed).toBe(true);
    expect(port.writable.locked).toBe(false);
    expect(port.readable.locked).toBe(false);
    // close() after the fact is a no-op that still resolves.
    await connection.close();
  });

  it("labels bluetooth and usb ports", () => {
    const bluetooth = new FakeSerialPort({
      bluetoothServiceClassId: "0cf12d31-fac3-4553-bd80-d6832e7b3959",
    });
    const usb = new FakeSerialPort({ usbVendorId: 0x1234, usbProductId: 0x5678 });
    expect(portLabel(bluetooth as unknown as SerialPort)).toContain("0cf12d31");
    expect(portLabel(usb as unknown as SerialPort)).toContain("4660:22136");
  });

  it("derives the vendor uuid for a model number", () => {
    expect(soundcoreVendorServiceUuid("3959")).toBe(
      "0cf12d31-fac3-4553-bd80-d6832e7b3959",
    );
  });
});

describe("port chooser filtering", () => {
  it("restricts the chooser to the supported vendor service by default", () => {
    const options = buildPortRequestOptions();
    expect(options.allowedBluetoothServiceClassIds).toEqual([A3959_VENDOR_SERVICE_UUID]);
    expect(options.filters).toEqual([{ bluetoothServiceClassId: A3959_VENDOR_SERVICE_UUID }]);
  });

  it("adds custom uuids and, opt-in, the standard SPP service", () => {
    const custom = "0cf12d31-fac3-4553-bd80-d6832e7b9999";
    const withCustom = buildPortRequestOptions({ customUuids: [custom] });
    expect(withCustom.allowedBluetoothServiceClassIds).toEqual([
      A3959_VENDOR_SERVICE_UUID,
      custom,
    ]);

    const withSpp = buildPortRequestOptions({ customUuids: [custom], includeSpp: true });
    expect(withSpp.allowedBluetoothServiceClassIds).toEqual([
      A3959_VENDOR_SERVICE_UUID,
      custom,
      SPP_SERVICE_UUID,
    ]);
    // filters and the allow list must stay in sync, otherwise Chrome hides the custom services
    expect(withSpp.filters.map((filter) => filter.bluetoothServiceClassId)).toEqual(
      withSpp.allowedBluetoothServiceClassIds,
    );
  });

  it("deduplicates repeated uuids", () => {
    const options = buildPortRequestOptions({
      customUuids: [A3959_VENDOR_SERVICE_UUID, SPP_SERVICE_UUID],
      includeSpp: true,
    });
    expect(options.allowedBluetoothServiceClassIds).toEqual([
      A3959_VENDOR_SERVICE_UUID,
      SPP_SERVICE_UUID,
    ]);
  });

  it("accepts Bluetooth ports and rejects USB serial adapters", () => {
    expect(
      isSupportedPort({ bluetoothServiceClassId: A3959_VENDOR_SERVICE_UUID } as SerialPortInfo),
    ).toBe(true);
    // A mapped Bluetooth port that does not report its service class id is still a candidate.
    expect(isSupportedPort({} as SerialPortInfo)).toBe(true);
    expect(isSupportedPort({ usbVendorId: 0x2341, usbProductId: 0x0043 } as SerialPortInfo)).toBe(
      false,
    );
  });
});

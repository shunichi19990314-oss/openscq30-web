import { describe, expect, it } from "vitest";

import { ParseError, concatBytes, encodeUtf8, toHex } from "../src/lib/bytes";
import {
  buildSanitizedLogCapture,
  formatSanitizedCapture,
  parseHexCapture,
  sanitizeCapture,
} from "../src/lib/captureSanitizer";
import { createPacket, encodePacket, takePacket } from "../src/lib/packet";
import {
  dualConnectionsDeviceBytes,
  macAddressFromBytes,
  parseDualConnectionsDevice,
  parseSerialNumber,
} from "../src/lib/structures/common";
import { ByteReader } from "../src/lib/bytes";

const SERIAL = "A1B2C3D4E5F6G7H8";
const MAC = "aa:bb:cc:dd:ee:ff";

function serialPacket(): Uint8Array {
  // [dual firmware: left 1.2, right 3.4][serial]
  const body = concatBytes([[1, 2, 3, 4], encodeUtf8(SERIAL)]);
  return encodePacket("inbound", createPacket([0x01, 0x05], body));
}

describe("sanitizeCapture (issue #7)", () => {
  it("redacts the serial number but keeps firmware and a valid checksum", () => {
    const { packets, droppedBytes } = sanitizeCapture(serialPacket());
    expect(droppedBytes).toBe(0);
    expect(packets).toHaveLength(1);
    expect(packets[0].redactions).toEqual(["serial number"]);
    expect(toHex(packets[0].bytes)).not.toContain(toHex(encodeUtf8(SERIAL)));

    const reparsed = takePacket("inbound", packets[0].bytes);
    expect(reparsed.kind).toBe("packet");
    if (reparsed.kind !== "packet") return;
    const reader = new ByteReader(reparsed.packet.body);
    expect([reader.u8(), reader.u8(), reader.u8(), reader.u8()]).toEqual([1, 2, 3, 4]);
    expect(parseSerialNumber(reader)).toBe("0000000000000000");
  });

  it("zeroes MAC addresses in dual-connection commands", () => {
    for (const command of [[0x0b, 0x81], [0x0b, 0x82], [0x0b, 0x83]] as const) {
      const raw = encodePacket(
        "outbound",
        createPacket(command, [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]),
      );
      const { packets } = sanitizeCapture(raw);
      expect(packets[0].redactions).toEqual(["mac address"]);
      const reparsed = takePacket("outbound", packets[0].bytes);
      expect(reparsed.kind).toBe("packet");
      if (reparsed.kind === "packet") {
        expect(macAddressFromBytes(reparsed.packet.body)).toBe("00:00:00:00:00:00");
      }
    }
  });

  it("blanks MAC and name in the dual-connection device list, keeping structure", () => {
    const entry = dualConnectionsDeviceBytes({
      isConnected: true,
      macAddress: MAC,
      name: "My Phone",
    });
    const raw = encodePacket("inbound", createPacket([0x0b, 0x01], concatBytes([[1, 1], entry])));
    const { packets } = sanitizeCapture(raw);
    expect(packets[0].redactions).toEqual(["mac address", "device name"]);
    expect(toHex(packets[0].bytes)).not.toContain(toHex(encodeUtf8("My Phone")));

    const reparsed = takePacket("inbound", packets[0].bytes);
    expect(reparsed.kind).toBe("packet");
    if (reparsed.kind !== "packet") return;
    const reader = new ByteReader(reparsed.packet.body);
    expect([reader.u8(), reader.u8()]).toEqual([1, 1]);
    const device = parseDualConnectionsDevice(reader);
    expect(device.isConnected).toBe(true);
    expect(device.macAddress).toBe("00:00:00:00:00:00");
    expect(device.name).toBe("");
  });

  it("blanks an unparsable dual-connection tail instead of leaking it", () => {
    // Entry length claims more than the body holds.
    const body = concatBytes([[1, 1, 0x28, 1], encodeUtf8("SecretName!!")]);
    const raw = encodePacket("inbound", createPacket([0x0b, 0x01], body));
    const { packets } = sanitizeCapture(raw);
    expect(packets[0].redactions).toContain("unparsed dual-connection tail");
    expect(toHex(packets[0].bytes)).not.toContain(toHex(encodeUtf8("SecretName")));
  });

  it("keeps unknown commands byte-for-byte", () => {
    const raw = encodePacket("inbound", createPacket([0x7f, 0x01], [9, 8, 7]));
    const { packets, droppedBytes } = sanitizeCapture(raw);
    expect(droppedBytes).toBe(0);
    expect(packets[0].redactions).toEqual([]);
    expect(packets[0].bytes).toEqual(raw);
  });

  it("resynchronizes around garbage and drops it", () => {
    const good = encodePacket("outbound", createPacket([0x01, 0x01]));
    const capture = concatBytes([[0xde, 0xad], good, [0x00, 0x01, 0x02], serialPacket()]);
    const { packets, droppedBytes } = sanitizeCapture(capture);
    expect(packets.map((p) => p.command)).toEqual([
      [0x01, 0x01],
      [0x01, 0x05],
    ]);
    expect(droppedBytes).toBe(5);
    expect(formatSanitizedCapture({ packets, droppedBytes })).toContain("# dropped 5 byte(s)");
  });

  it("drops a packet with a bad checksum rather than passing it through", () => {
    const raw = new Uint8Array(serialPacket());
    raw[raw.length - 1] ^= 0xff;
    const { packets, droppedBytes } = sanitizeCapture(raw);
    expect(packets).toHaveLength(0);
    expect(droppedBytes).toBe(raw.length);
  });
});

describe("parseHexCapture", () => {
  it("accepts log-style hex in its common shapes", () => {
    const expected = Uint8Array.from([0x08, 0xee, 0x00, 0x01]);
    expect(parseHexCapture("08 ee 00 01")).toEqual(expected);
    expect(parseHexCapture("0x08, 0xee, 0x00, 0x01")).toEqual(expected);
    expect(parseHexCapture("08ee0001")).toEqual(expected);
    expect(parseHexCapture("0000: 08 ee 00 01")).toEqual(expected);
    expect(parseHexCapture("# comment\n08 ee\n// note\n00 01\n")).toEqual(expected);
  });

  it("round-trips a sanitized capture", () => {
    const { packets } = sanitizeCapture(serialPacket());
    const text = formatSanitizedCapture({ packets, droppedBytes: 0 });
    expect(parseHexCapture(text)).toEqual(packets[0].bytes);
  });

  it("rejects invalid tokens with the line number", () => {
    expect(() => parseHexCapture("08 ee\nzz")).toThrow(ParseError);
    expect(() => parseHexCapture("08 ee\nzz")).toThrow(/line 2/);
    expect(() => parseHexCapture("08e")).toThrow(/invalid hex token/);
  });
});

describe("buildSanitizedLogCapture", () => {
  it("keeps only tx/rx packet hex, redacts identifiers, and round-trips", () => {
    const macPacket = encodePacket(
      "outbound",
      createPacket([0x0b, 0x82], [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]),
    );
    const capture = buildSanitizedLogCapture([
      { level: "info", detail: `connected to ${MAC}` },
      { level: "tx", detail: toHex(macPacket) },
      { level: "rx", detail: toHex(serialPacket()) },
      { level: "error", detail: SERIAL },
      { level: "rx" },
      { level: "tx", detail: "not hex at all" },
    ]);

    expect(capture.packetCount).toBe(2);
    expect(capture.redactionCount).toBe(2);
    expect(capture.droppedBytes).toBe(0);
    expect(capture.text).toContain("# tx");
    expect(capture.text).toContain("# rx");
    expect(capture.text).not.toContain(toHex(encodeUtf8(SERIAL)));
    expect(capture.text).not.toContain("aa bb cc dd ee ff");
    expect(capture.text).not.toContain(MAC);

    // The pasted text parses back into exactly the sanitized packets.
    const reparsed = sanitizeCapture(parseHexCapture(capture.text));
    expect(reparsed.packets).toHaveLength(2);
    expect(reparsed.droppedBytes).toBe(0);
  });

  it("returns a header-only capture when the log has no packets", () => {
    const capture = buildSanitizedLogCapture([{ level: "info", detail: "hello" }]);
    expect(capture.packetCount).toBe(0);
    expect(capture.redactionCount).toBe(0);
    expect(capture.text).not.toContain("hello");
  });
});

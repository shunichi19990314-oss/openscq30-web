import type { ChecksumKind, Command, Direction } from "../../src/lib/packet";

/**
 * Sanitized, synthetic packet fixtures for the framing parser (issue #7).
 *
 * Every fixture is hand-built from the documented packet layout
 * (`[direction][command][little-endian length][body][checksum]`); none of
 * them was captured from a real device, so they contain no serial numbers,
 * MAC addresses, or other private identifiers. Contributors adding captured
 * fixtures should sanitize them the same way before committing.
 *
 * The base packet most cases mutate is an inbound `01 01` command with body
 * `01 02 03`: `09ff000001 0101 0d00 010203 1e`.
 */
export interface PacketFixture {
  readonly name: string;
  /** Hex-encoded bytes handed to `takePacket`. */
  readonly hex: string;
  readonly direction?: Direction;
  readonly checksumKind?: ChecksumKind;
  readonly expectedKind: "packet" | "incomplete" | "error";
  /** Substring the parse error message must contain (error cases only). */
  readonly errorIncludes?: string;
  /** Expected command (packet cases only). */
  readonly command?: Command;
  /** Expected hex-encoded body (packet cases only). */
  readonly bodyHex?: string;
  /** Expected consumed byte count (packet cases only). */
  readonly consumedLength?: number;
}

export const PACKET_FIXTURES: readonly PacketFixture[] = [
  {
    name: "valid inbound packet",
    hex: "09ff00000101010d000102031e",
    expectedKind: "packet",
    command: [0x01, 0x01],
    bodyHex: "010203",
    consumedLength: 13,
  },
  {
    name: "empty buffer waits for more data",
    hex: "",
    expectedKind: "incomplete",
  },
  {
    name: "truncated header waits for more data",
    hex: "09ff00000101",
    expectedKind: "incomplete",
  },
  {
    name: "truncated body waits for more data",
    hex: "09ff00000101010d000102",
    expectedKind: "incomplete",
  },
  {
    name: "missing checksum byte waits for more data",
    hex: "09ff00000101010d00010203",
    expectedKind: "incomplete",
  },
  {
    name: "bad checksum is an error, not incomplete",
    hex: "09ff00000101010d000102031f",
    expectedKind: "error",
    errorIncludes: "checksum mismatch",
  },
  {
    name: "outbound packet read as inbound is a direction mismatch",
    hex: "08ee00000001010a0002",
    expectedKind: "error",
    errorIncludes: "packet direction mismatch",
  },
  {
    name: "garbage prefix is a direction mismatch",
    hex: "000000000001010a0000",
    expectedKind: "error",
    errorIncludes: "packet direction mismatch",
  },
  {
    name: "declared length of zero is implausible",
    hex: "09ff00000101010000",
    expectedKind: "error",
    errorIncludes: "implausible packet length: 0",
  },
  {
    name: "declared length below the header plus checksum is implausible",
    hex: "09ff00000101010900",
    expectedKind: "error",
    errorIncludes: "implausible packet length: 9",
  },
  {
    name: "declared length one past the maximum is implausible, not incomplete",
    // 8193 = 0x2001, little endian. The buffer is short, but waiting for
    // 8193 bytes would grow the receive buffer forever, so this must fail.
    hex: "09ff00000101010120",
    expectedKind: "error",
    errorIncludes: "implausible packet length: 8193",
  },
  {
    name: "declared length of 65535 is implausible, not incomplete",
    hex: "09ff0000010101ffff",
    expectedKind: "error",
    errorIncludes: "implausible packet length: 65535",
  },
  {
    name: "declared length exactly at the maximum waits for the rest",
    // 8192 = 0x2000, little endian; only the header has arrived so far.
    hex: "09ff00000101010020",
    expectedKind: "incomplete",
  },
  {
    name: "unknown command still parses at the framing layer",
    // Framing does not know the command set; rejecting or ignoring unknown
    // commands is the device layer's job, so this must not be an error here.
    hex: "09ff0000017f7f0a0011",
    expectedKind: "packet",
    command: [0x7f, 0x7f],
    bodyHex: "",
    consumedLength: 10,
  },
  {
    name: "trailing bytes are left for the next packet",
    hex: "09ff00000101010d000102031e09ff00000101030b00051d",
    expectedKind: "packet",
    command: [0x01, 0x01],
    bodyHex: "010203",
    consumedLength: 13,
  },
  {
    name: "empty packet without a checksum",
    hex: "09ff00000101010900",
    checksumKind: "none",
    expectedKind: "packet",
    command: [0x01, 0x01],
    bodyHex: "",
    consumedLength: 9,
  },
  {
    name: "declared length below the header is implausible without a checksum",
    hex: "09ff00000101010800",
    checksumKind: "none",
    expectedKind: "error",
    errorIncludes: "implausible packet length: 8",
  },
];

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) {
    throw new Error(`invalid hex fixture: ${JSON.stringify(hex)}`);
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Sanitizes a raw packet capture so it can be attached to a public issue or
 * turned into a test fixture (#7).
 *
 * A capture is a byte stream that may contain outbound and inbound packets
 * back to back, possibly with unrelated garbage between them (for example
 * when copied out of a Bluetooth log). Each well-formed packet is re-encoded
 * with identifying fields replaced by fixed placeholders and a fresh
 * checksum, so the result still parses exactly like the original:
 *
 * - `01 01` (state update): the 16-byte serial number at body offset 16
 *   (after TWS status, battery and the 10 dual-firmware bytes) becomes
 *   `0000000000000000`; every other field is kept.
 * - `01 05` (serial number and firmware): the 16-byte serial number after
 *   the 10 dual-firmware bytes (5 ASCII bytes per side) becomes
 *   `0000000000000000`; firmware is kept.
 * - `0b 81` / `0b 82` / `0b 83` (dual-connection disconnect/connect/forget):
 *   the 6-byte MAC address becomes `00:00:00:00:00:00`.
 * - `0b 01` (dual-connection device list): every entry's MAC address is
 *   zeroed and its device name is blanked, keeping entry lengths and
 *   connection flags so multipoint parsing can still be tested.
 *
 * Bytes that do not form a well-formed packet are dropped and counted, never
 * copied through: garbage could contain anything, including identifiers.
 * Unknown commands are kept as-is (their bodies carry settings, not
 * identifiers, in every command known so far) so new-device captures stay
 * useful for protocol work.
 */

import { ParseError, toHex } from "./bytes";
import {
  DIRECTION_BYTES,
  encodePacket,
  takePacket,
  type Command,
  type Direction,
  type Packet,
} from "./packet";
import { SERIAL_NUMBER_LENGTH, defaultSerialNumber } from "./structures/common";

export interface SanitizedPacket {
  readonly direction: Direction;
  readonly command: Command;
  /** Re-encoded packet bytes, checksum included. */
  readonly bytes: Uint8Array;
  /** Names of the fields that were replaced, e.g. `["serial number"]`. */
  readonly redactions: readonly string[];
}

export interface SanitizedCapture {
  readonly packets: readonly SanitizedPacket[];
  /** Bytes dropped because they were not part of a well-formed packet. */
  readonly droppedBytes: number;
}

const DUAL_FIRMWARE_BYTES = 10;
/** Serial number offset in the A3959 state update body (see docs/protocol.en.md). */
const STATE_UPDATE_SERIAL_OFFSET = 16;
const MAC_BYTES = 6;

function isCommand(command: Command, a: number, b: number): boolean {
  return command[0] === a && command[1] === b;
}

/**
 * Overwrites the serial number at `offset` with the all-zero placeholder.
 * A body that ends inside the serial field is redacted up to its end rather
 * than leaking the partial serial. Returns whether anything was replaced.
 */
function redactSerialNumber(body: Uint8Array, offset: number): boolean {
  const start = Math.min(offset, body.length);
  const end = Math.min(offset + SERIAL_NUMBER_LENGTH, body.length);
  for (let i = start; i < end; i++) {
    body[i] = defaultSerialNumber.charCodeAt(i - offset);
  }
  return end > start;
}

/** Replaces identifying fields in a packet body, in place on a copy. */
function redactBody(
  direction: Direction,
  packet: Packet,
): { body: Uint8Array; redactions: string[] } {
  const body = new Uint8Array(packet.body);
  const redactions: string[] = [];

  if (direction === "inbound" && isCommand(packet.command, 0x01, 0x01)) {
    // State update: [tws (2)][battery (4)][dual firmware (10)][serial (16)]...
    if (redactSerialNumber(body, STATE_UPDATE_SERIAL_OFFSET)) {
      redactions.push("serial number");
    }
  } else if (direction === "inbound" && isCommand(packet.command, 0x01, 0x05)) {
    // [dual firmware (10 bytes)][serial number (16 bytes)]...
    if (redactSerialNumber(body, DUAL_FIRMWARE_BYTES)) {
      redactions.push("serial number");
    }
  } else if (
    direction === "outbound" &&
    packet.command[0] === 0x0b &&
    (packet.command[1] === 0x81 || packet.command[1] === 0x82 || packet.command[1] === 0x83)
  ) {
    const end = Math.min(MAC_BYTES, body.length);
    body.fill(0, 0, end);
    if (end > 0) redactions.push("mac address");
  } else if (direction === "inbound" && isCommand(packet.command, 0x0b, 0x01)) {
    // [total packets][current index][entries...]; each entry is
    // [length][connected flag][6-byte MAC][name...] with length covering
    // the whole entry. Walk entries defensively: a malformed entry stops
    // the walk and the rest of the body is blanked rather than leaked.
    let offset = 2;
    let entries = 0;
    while (offset < body.length) {
      const entryLength = body[offset];
      if (entryLength < 2 + MAC_BYTES || offset + entryLength > body.length) {
        body.fill(0, offset);
        redactions.push("unparsed dual-connection tail");
        break;
      }
      body.fill(0, offset + 2, offset + 2 + MAC_BYTES);
      body.fill(0, offset + 2 + MAC_BYTES, offset + entryLength);
      entries++;
      offset += entryLength;
    }
    if (entries > 0) redactions.push("mac address", "device name");
  }

  return { body, redactions };
}

function startsWithDirection(bytes: Uint8Array, offset: number, direction: Direction): boolean {
  const marker = DIRECTION_BYTES[direction];
  if (offset + marker.length > bytes.length) return false;
  return marker.every((byte, i) => bytes[offset + i] === byte);
}

/**
 * Scans a raw capture, re-encoding every well-formed packet with identifiers
 * redacted. Resynchronizes after garbage by advancing one byte at a time
 * until a direction marker starts a packet that parses cleanly.
 */
export function sanitizeCapture(capture: Uint8Array): SanitizedCapture {
  const packets: SanitizedPacket[] = [];
  let droppedBytes = 0;
  let offset = 0;

  while (offset < capture.length) {
    let consumed = false;
    for (const direction of ["outbound", "inbound"] as const) {
      if (!startsWithDirection(capture, offset, direction)) continue;
      const result = takePacket(direction, capture.subarray(offset));
      if (result.kind !== "packet") continue;
      const { body, redactions } = redactBody(direction, result.packet);
      packets.push({
        direction,
        command: result.packet.command,
        bytes: encodePacket(direction, { command: result.packet.command, body }),
        redactions,
      });
      offset += result.length;
      consumed = true;
      break;
    }
    if (!consumed) {
      droppedBytes++;
      offset++;
    }
  }

  return { packets, droppedBytes };
}

/**
 * Parses hex text as copied from the communication log or a Bluetooth log:
 * whitespace/comma/semicolon separated bytes (`08 ee 00`, `0x08, 0xee`),
 * continuous hex (`08ee00`), leading `offset:` columns, and `#` / `//`
 * comment lines are all accepted. Anything else is a ParseError naming the
 * line, so a capture is never silently misread.
 */
export function parseHexCapture(text: string): Uint8Array {
  const bytes: number[] = [];
  const lines = text.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    let line = lines[lineIndex].trim();
    if (line === "" || line.startsWith("#") || line.startsWith("//")) continue;
    line = line.replace(/^[0-9a-fA-F]{1,8}:\s*/, "");
    for (const token of line.split(/[\s,;]+/).filter((t) => t !== "")) {
      const hex = token.replace(/^0x/i, "");
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) {
        throw new ParseError(
          `invalid hex token ${JSON.stringify(token)} on line ${lineIndex + 1}`,
        );
      }
      for (let i = 0; i < hex.length; i += 2) {
        bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
      }
    }
  }
  return Uint8Array.from(bytes);
}

/** A communication-log entry, as produced by the session layer. */
export interface LogCaptureEntry {
  readonly level: string;
  readonly detail?: string;
}

export interface SanitizedLogCapture {
  /** Paste-ready text; `#` comment lines mark direction and redactions. */
  readonly text: string;
  readonly packetCount: number;
  /** Number of identifying fields replaced across all packets. */
  readonly redactionCount: number;
  readonly droppedBytes: number;
}

/**
 * Builds a shareable capture from communication-log entries: only `tx`/`rx`
 * entries carrying packet hex are kept, each packet is sanitized, and the
 * result round-trips through {@link parseHexCapture} (direction markers are
 * `#` comments). Non-packet log lines never reach the output, so free-form
 * messages cannot leak identifiers either.
 */
export function buildSanitizedLogCapture(
  entries: readonly LogCaptureEntry[],
): SanitizedLogCapture {
  const lines = [
    "# openscq30-web sanitized capture: serial number, MAC addresses and device names redacted",
  ];
  let packetCount = 0;
  let redactionCount = 0;
  let droppedBytes = 0;

  for (const entry of entries) {
    if ((entry.level !== "tx" && entry.level !== "rx") || !entry.detail) continue;
    let raw: Uint8Array;
    try {
      raw = parseHexCapture(entry.detail);
    } catch {
      continue; // Not packet hex; never copy unparsed text through.
    }
    const sanitized = sanitizeCapture(raw);
    droppedBytes += sanitized.droppedBytes;
    for (const packet of sanitized.packets) {
      lines.push(`# ${entry.level}`, toHex(packet.bytes));
      packetCount++;
      redactionCount += packet.redactions.length;
    }
  }

  if (droppedBytes > 0) {
    lines.push(`# dropped ${droppedBytes} byte(s) that were not part of a packet`);
  }
  return { text: lines.join("\n"), packetCount, redactionCount, droppedBytes };
}

/** One packet per line, space-separated hex, ready to paste into an issue. */
export function formatSanitizedCapture(capture: SanitizedCapture): string {
  const lines = capture.packets.map((packet) => toHex(packet.bytes));
  if (capture.droppedBytes > 0) {
    lines.push(`# dropped ${capture.droppedBytes} byte(s) that were not part of a packet`);
  }
  return lines.join("\n");
}

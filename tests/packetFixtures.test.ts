import { describe, expect, it } from "vitest";

import { encodePacket, takePacket } from "../src/lib/packet";
import { PACKET_FIXTURES, bytesToHex, hexToBytes } from "./fixtures/packetFixtures";

describe("packet fixtures (issue #7)", () => {
  for (const fixture of PACKET_FIXTURES) {
    it(fixture.name, () => {
      const result = takePacket(
        fixture.direction ?? "inbound",
        hexToBytes(fixture.hex),
        fixture.checksumKind ?? "suffix",
      );
      expect(result.kind).toBe(fixture.expectedKind);
      if (result.kind === "error") {
        expect(result.error).toBeInstanceOf(Error);
        if (fixture.errorIncludes !== undefined) {
          expect((result.error as Error).message).toContain(fixture.errorIncludes);
        }
      }
      if (result.kind === "packet") {
        expect(result.packet.command).toEqual(fixture.command);
        expect(bytesToHex(result.packet.body)).toBe(fixture.bodyHex);
        expect(result.length).toBe(fixture.consumedLength);
      }
    });
  }

  it("parses the packet after trailing bytes as its own packet", () => {
    const bytes = hexToBytes("09ff00000101010d000102031e09ff00000101030b00051d");
    const first = takePacket("inbound", bytes);
    expect(first.kind).toBe("packet");
    if (first.kind !== "packet") return;
    const second = takePacket("inbound", bytes.subarray(first.length));
    expect(second.kind).toBe("packet");
    if (second.kind !== "packet") return;
    expect(second.packet.command).toEqual([0x01, 0x03]);
    expect(bytesToHex(second.packet.body)).toBe("05");
    expect(first.length + second.length).toBe(bytes.length);
  });
});

/** Deterministic PRNG so the mutation sweep below is reproducible in CI. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("packet parser mutation sweep (issue #7)", () => {
  it("never throws and only returns well-formed packets for mutated input", () => {
    const random = seededRandom(0x5eed);
    const base = hexToBytes("09ff00000101010d000102031e");
    const kinds = new Set<string>();

    for (let iteration = 0; iteration < 2000; iteration++) {
      let buffer: Uint8Array;
      const mode = iteration % 3;
      if (mode === 0) {
        // Flip a few bytes of a valid packet.
        buffer = new Uint8Array(base);
        const flips = 1 + Math.floor(random() * 4);
        for (let i = 0; i < flips; i++) {
          buffer[Math.floor(random() * buffer.length)] = Math.floor(random() * 256);
        }
      } else if (mode === 1) {
        // Truncate or extend a valid packet.
        const extra = Math.floor(random() * 16);
        buffer = new Uint8Array(base.length + extra);
        buffer.set(base);
        for (let i = base.length; i < buffer.length; i++) {
          buffer[i] = Math.floor(random() * 256);
        }
        buffer = buffer.subarray(0, Math.floor(random() * (buffer.length + 1)));
      } else {
        // Pure garbage.
        buffer = new Uint8Array(Math.floor(random() * 65));
        for (let i = 0; i < buffer.length; i++) {
          buffer[i] = Math.floor(random() * 256);
        }
      }

      let result: ReturnType<typeof takePacket> | undefined;
      expect(() => {
        result = takePacket("inbound", buffer);
      }).not.toThrow();
      if (result === undefined) throw new Error("takePacket returned nothing");
      kinds.add(result.kind);

      if (result.kind === "packet") {
        // A parsed packet must fit in the buffer and re-encode to exactly
        // the bytes it consumed, checksum included.
        expect(result.length).toBeGreaterThanOrEqual(10);
        expect(result.length).toBeLessThanOrEqual(buffer.length);
        expect(bytesToHex(encodePacket("inbound", result.packet))).toBe(
          bytesToHex(buffer.subarray(0, result.length)),
        );
      }
      if (result.kind === "error") {
        expect(result.error).toBeInstanceOf(Error);
      }
    }

    // The sweep is only meaningful if it actually reached every outcome.
    expect(kinds).toEqual(new Set(["packet", "incomplete", "error"]));
  });
});

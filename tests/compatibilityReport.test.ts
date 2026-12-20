import { describe, expect, it } from "vitest";

import { buildCompatibilityReport } from "../src/lib/compatibilityReport";

describe("compatibility report", () => {
  it("includes the environment and firmware facts issue #8 asks for", () => {
    const report = buildCompatibilityReport({
      appVersion: "1.1.0",
      userAgent: "Mozilla/5.0 (X11; CrOS x86_64) Chrome/138.0",
      platform: "Linux x86_64",
      language: "ja",
      deviceModel: "A3959",
      firmwareLeft: "1.2",
      firmwareRight: "1.2",
      twsConnected: true,
    });
    expect(report).toContain("- App version: 1.1.0");
    expect(report).toContain("- Device model: A3959");
    expect(report).toContain("- Firmware (left): 1.2");
    expect(report).toContain("- Firmware (right): 1.2");
    expect(report).toContain("- Both earbuds connected (TWS): yes");
    expect(report).toContain("Chrome/138.0");
    expect(report).toContain("- Platform: Linux x86_64");
    expect(report).toContain("- Language: ja");
    expect(report).toContain("- Connecting: worked");
    expect(report).toContain("edit before posting");
  });

  it("never includes serial numbers or MAC addresses", () => {
    const report = buildCompatibilityReport({
      appVersion: "1.1.0",
      userAgent: "Chrome/138.0",
      deviceModel: "A3959",
      firmwareLeft: null,
      firmwareRight: undefined,
      twsConnected: false,
    });
    expect(report).not.toMatch(/serial(?! numbers and MAC)/i);
    expect(report).toContain("Serial numbers and MAC addresses are intentionally omitted.");
    expect(report).toContain("- Firmware (left): unknown");
    expect(report).toContain("- Firmware (right): unknown");
    expect(report).toContain("- Both earbuds connected (TWS): no");
    expect(report).not.toContain("- Platform:");
    expect(report).not.toContain("- Language:");
  });

  it("flattens newlines and backticks in caller-supplied values", () => {
    const report = buildCompatibilityReport({
      appVersion: "1.1.0\n- injected: yes",
      userAgent: "Chrome`138\n- injected: yes",
      deviceModel: "A3959",
      twsConnected: true,
    });
    expect(report).not.toContain("\n- injected:");
    expect(report).not.toContain("`");
  });
});

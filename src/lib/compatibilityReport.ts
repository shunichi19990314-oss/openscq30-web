/**
 * Builds the compatibility report users paste into issue #8.
 *
 * The report intentionally contains no serial number, MAC address, or other
 * private identifier: only the environment and firmware facts needed to
 * prioritise fixes and device support. Callers pass already-formatted
 * firmware strings so this stays independent of the device structures.
 */
export interface CompatibilityReportInput {
  readonly appVersion: string;
  readonly userAgent: string;
  readonly platform?: string;
  readonly language?: string;
  readonly deviceModel: string;
  readonly firmwareLeft?: string | null;
  readonly firmwareRight?: string | null;
  readonly twsConnected: boolean;
}

function clean(value: string | undefined | null): string {
  const cleaned = (value ?? "").replace(/[\r\n`]+/g, " ").trim();
  return cleaned === "" ? "unknown" : cleaned;
}

export function buildCompatibilityReport(input: CompatibilityReportInput): string {
  const lines = [
    "Compatibility report (OpenSCQ30 Web)",
    "",
    `- App version: ${clean(input.appVersion)}`,
    `- Device model: ${clean(input.deviceModel)}`,
    `- Firmware (left): ${clean(input.firmwareLeft)}`,
    `- Firmware (right): ${clean(input.firmwareRight)}`,
    `- Both earbuds connected (TWS): ${input.twsConnected ? "yes" : "no"}`,
    `- Browser / OS (user agent): ${clean(input.userAgent)}`,
  ];
  if (input.platform !== undefined && input.platform.trim() !== "") {
    lines.push(`- Platform: ${clean(input.platform)}`);
  }
  if (input.language !== undefined && input.language.trim() !== "") {
    lines.push(`- Language: ${clean(input.language)}`);
  }
  lines.push(
    "- Connecting: worked",
    "- Changing settings: worked / did not work / not tested (edit before posting)",
    "",
    "Serial numbers and MAC addresses are intentionally omitted.",
  );
  return lines.join("\n");
}

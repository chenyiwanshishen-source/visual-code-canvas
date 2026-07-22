export function normalizeCssColorToHex(value) {
  const byteHex = (number) => Math.round(Math.max(0, Math.min(255, number)))
    .toString(16)
    .padStart(2, "0");
  const parseRgbChannel = (channel) => {
    const channelInput = String(channel).trim();
    if (!channelInput) return null;
    const number = Number.parseFloat(channelInput);
    if (!Number.isFinite(number)) return null;
    return channelInput.endsWith("%") ? (number / 100) * 255 : number;
  };
  const parseAlpha = (channel) => {
    if (channel == null || String(channel).trim() === "") return 1;
    const channelInput = String(channel).trim();
    const number = Number.parseFloat(channelInput);
    if (!Number.isFinite(number)) return null;
    return Math.max(0, Math.min(1, channelInput.endsWith("%") ? number / 100 : number));
  };
  const input = String(value ?? "").trim().toLowerCase();
  if (!input) return null;
  if (input === "transparent") return "#00000000";

  const hexMatch = input.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (hexMatch) {
    const digits = hexMatch[1];
    if (digits.length === 3 || digits.length === 4) {
      return `#${[...digits].map((digit) => `${digit}${digit}`).join("")}`;
    }
    return `#${digits}`;
  }

  const rgbMatch = input.match(/^rgba?\((.*)\)$/);
  if (!rgbMatch) return null;
  const body = rgbMatch[1].trim();
  const commaSyntax = body.includes(",");
  let channels;
  let alphaInput;
  if (commaSyntax) {
    const parts = body.split(",").map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    channels = parts.slice(0, 3);
    alphaInput = parts[3];
  } else {
    const [channelInput, explicitAlpha, ...extraAlpha] = body.split("/").map((part) => part.trim());
    if (extraAlpha.length) return null;
    channels = channelInput.split(/\s+/).filter(Boolean);
    alphaInput = explicitAlpha;
    if (channels.length !== 3) return null;
  }

  const rgb = channels.map(parseRgbChannel);
  const alpha = parseAlpha(alphaInput);
  if (rgb.some((channel) => channel == null) || alpha == null) return null;
  const color = `#${rgb.map(byteHex).join("")}`;
  return alpha < 1 ? `${color}${byteHex(alpha * 255)}` : color;
}

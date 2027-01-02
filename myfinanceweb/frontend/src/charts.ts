import { formatCents } from "./domain/logic";

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const compact = (cents: number) => COMPACT.format(cents / 100);

export function theme() {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(`--${name}`).trim();
  return {
    text: color("text"), muted: color("muted"), surface: color("surface"), border: color("border"),
    series: Array.from({ length: 8 }, (_, index) => color(`series-${index + 1}`)),
  };
}

export function baseOption(colors: ReturnType<typeof theme>, description: string, categories: string[]) {
  const text = { color: colors.muted, fontSize: 12 };
  return {
    animation: false,
    aria: { show: true, label: { description } },
    textStyle: { fontFamily: getComputedStyle(document.body).fontFamily },
    grid: { left: 0, right: 12, top: 14, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
    tooltip: {
      trigger: "axis", confine: true, valueFormatter: (cents: unknown) => typeof cents === "number" ? formatCents(cents) : "–",
      backgroundColor: colors.surface, borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 13 }, axisPointer: { lineStyle: { color: colors.muted, type: "solid" } },
    },
    xAxis: {
      type: "category", data: categories, axisTick: { show: false }, axisLabel: { ...text, hideOverlap: true },
      axisLine: { lineStyle: { color: colors.border } },
    },
    yAxis: {
      type: "value", minInterval: 100, axisLabel: { ...text, formatter: compact },
      splitLine: { lineStyle: { color: colors.border } },
    },
  };
}

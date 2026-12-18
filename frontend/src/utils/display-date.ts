const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" });
const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export function displayDate(value?: Date | string | null): string {
  if (!value) return "-";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value.split("-").reverse().join("-");
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? day.format(date).replace(/\//g, "-") : "-";
}

export function displayDateTime(value?: Date | string | null): string {
  const date = displayDate(value);
  if (!value || date === "-") return "-";
  return `${date} ${time.format(new Date(value))}`;
}

type DateTimeOptions = {
  timeZone?: string;
  year?: "auto" | "always";
  seconds?: boolean;
  zeroPad?: boolean;
  now?: Date;
};

// Display only: storage/API timestamps remain unchanged. Keep each screen's timezone.
export function formatAppDate(value: string | null | undefined, options: DateTimeOptions = {}): string {
  if (!value) return "不明";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "不明";
  const formatter = new Intl.DateTimeFormat("ja-JP", {
    timeZone: options.timeZone,
    year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "2-digit", second: options.seconds ? "2-digit" : undefined,
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
  const currentYear = formatter.formatToParts(options.now ?? new Date()).find(({ type }) => type === "year")?.value;
  const year = options.year === "always" || parts.year !== currentYear ? `${parts.year}/` : "";
  const seconds = options.seconds ? `:${parts.second.padStart(2, "0")}` : "";
  const numericPart = (value: string) => String(Number(value)).padStart(options.zeroPad ? 2 : 1, "0");
  return `${year}${numericPart(parts.month)}/${numericPart(parts.day)} ${numericPart(parts.hour)}:${parts.minute.padStart(2, "0")}${seconds}`;
}

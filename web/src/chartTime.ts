import { TickMarkType, type Time } from "lightweight-charts";

export function timeToFullDate(time: Time): string {
  if (typeof time === "string") {
    const match = time.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : time;
  }

  if (typeof time === "number") {
    return new Date(time * 1000).toISOString().slice(0, 10);
  }

  return `${time.year}-${String(time.month).padStart(2, "0")}-${String(
    time.day
  ).padStart(2, "0")}`;
}

function timeToClock(time: Time): string | null {
  if (typeof time === "string") {
    const match = time.match(/[T ](\d{2}:\d{2})(:\d{2})?/);
    if (!match) return null;
    return `${match[1]}${match[2] ?? ":00"}`;
  }

  if (typeof time === "number") {
    return new Date(time * 1000).toISOString().slice(11, 19);
  }

  return null;
}

export function formatAxisTime(time: Time, tickMarkType?: TickMarkType): string {
  const fullDate = timeToFullDate(time);
  const clock = timeToClock(time);

  if (tickMarkType === TickMarkType.Time || tickMarkType === TickMarkType.TimeWithSeconds) {
    if (clock) {
      return tickMarkType === TickMarkType.TimeWithSeconds
        ? clock.slice(0, 8)
        : clock.slice(0, 5);
    }
    return fullDate;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(fullDate)) {
    return fullDate;
  }

  if (tickMarkType === TickMarkType.DayOfMonth) {
    return fullDate.slice(5, 10);
  }

  return fullDate;
}

export function formatCrosshairTime(time: Time): string {
  const fullDate = timeToFullDate(time);
  const clock = timeToClock(time);
  return clock ? `${fullDate} ${clock}` : fullDate;
}

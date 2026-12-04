// Day navigation rules for the today screen's journal card (V-040).
import { addDays } from "./ui.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function validDate(value) {
  if (typeof value !== "string" || !ISO.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

// Where each control leads from the day being shown; today is the day the server calls today.
export function navTargets(viewDate, today) {
  return { prev: addDays(viewDate, -1), next: addDays(viewDate, 1), today, isToday: viewDate === today };
}

export const prevLabel = isToday => (isToday ? "◀ 어제" : "◀ 전날");
export const nextLabel = isToday => (isToday ? "▶ 내일" : "▶ 다음날");

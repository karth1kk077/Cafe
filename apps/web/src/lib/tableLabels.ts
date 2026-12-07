const tableCollator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export function compareTableNumbers(left: { number: string }, right: { number: string }) {
  return tableCollator.compare(left.number, right.number);
}

export function tableLabel(number: string) {
  if (!number) return "Table";
  return /^table[-\s]/i.test(number) ? number : `Table ${number}`;
}

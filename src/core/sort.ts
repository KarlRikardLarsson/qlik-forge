/**
 * Swedish order, so å, ä, and ö (and æ and ø) sort after z whatever the editor
 * language is. Numbers sort by value: "2. Load" comes before "10. Archive".
 */
const collator = new Intl.Collator("sv", { numeric: true });

export function compareNames(left: string, right: string): number {
  return collator.compare(left, right);
}

export function sortByName<T extends { name: string }>(items: readonly T[]): T[] {
  return [...items].sort((left, right) => compareNames(left.name, right.name));
}

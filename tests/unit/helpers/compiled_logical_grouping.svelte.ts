export function and_of_or(a: boolean, b: boolean, c: boolean): boolean {
  return a && (b || c);
}

export function or_then_and(a: boolean, b: boolean, c: boolean): boolean {
  return (a || b) && c;
}

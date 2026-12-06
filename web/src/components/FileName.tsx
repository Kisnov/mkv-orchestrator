/** `full` leaves the cut to the column width instead of 75 characters. */
export function FileName({ value, full = false }: { value: string; full?: boolean }) {
  const characters = Array.from(value);
  if (full) return <span className="file-name whitespace-nowrap align-middle" title={value}>{value}</span>;
  const display = characters.length > 75 ? `${characters.slice(0, 75).join("")}…` : value;
  return <span className="file-name whitespace-nowrap align-middle" title={value}>{characters.length > 75 ? <><span className="desktop-file-name">{display}</span><span className="mobile-file-name">{value}</span></> : value}</span>;
}

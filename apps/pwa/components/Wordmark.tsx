/* The canonical Se•nu wordmark (BRAND.md). Reuses the brand SVG asset — never
 * recreated. Maroon only; no lime, no gradient (BRAND.md "Don't"). */
export function Wordmark({ className }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return (
    <img
      src="/brand/wordmark.svg"
      alt="Senu"
      className={className ?? "wordmark"}
      width={196}
      height={72}
    />
  );
}

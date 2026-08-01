export function privacyReceipt(privateFacts: string[], publicFacts: string[]): string {
  return `<aside class="privacy-receipt" aria-label="Privacy receipt">
    <strong>Privacy receipt</strong>
    <span><b>Encrypted:</b> ${privateFacts.join("; ")}</span>
    <span><b>Public:</b> ${publicFacts.join("; ")}</span>
  </aside>`;
}

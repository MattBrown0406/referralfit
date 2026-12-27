// Must match the disclosure recorded at signature. A mismatch fails closed.
export function programPermission(practice: string, client: unknown) {
  const name = typeof client === 'string' ? client.trim() : '';
  return `I authorize ${practice} to share the information I submitted about ${name} with treatment programs selected by ${practice} only to evaluate clinical appropriateness and verify insurance benefits. This may include identifying information, written insurance details, substance use, mental health, medical and family history, and written responses. Card images are excluded. This permission lasts 90 days. I can withdraw it at any time by writing to ${practice}. Withdrawal cannot undo prior disclosures. Recipients may redisclose information where permitted by law. I may decline without affecting this submission or requesting help. This permission does not replace the client’s own authorization when required.`;
}

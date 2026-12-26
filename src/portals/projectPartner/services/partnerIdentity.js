// Include inactive accounts when deciding whether an identifier is ambiguous.
export const partnerLookup = `SELECT p.*, EXISTS (
  SELECT 1 FROM projectpartner other
  WHERE other.id <> p.id AND (
    TRIM(other.contact) = TRIM(p.contact) OR
    LOWER(TRIM(other.email)) = NULLIF(LOWER(TRIM(p.email)), '')
  )
) AS shared_identity FROM projectpartner p`;

export const identityConflict = "More than one partner shares these details. Contact support to verify your account.";

export function partnerMobile(value) {
  const digits = String(value ?? "").trim().replace(/[ ()-]/g, "");
  return digits.match(/^(?:\+?91|0)?([6-9]\d{9})$/)?.[1] ?? null;
}

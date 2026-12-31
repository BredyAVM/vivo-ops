// Public play metadata is only a display filter. The private mapping is checked
// again in the same transaction as the existing CRM reservation.
export function canOfferGroupBenefit(rules: Record<string, unknown> | null | undefined) {
  if (!rules || !Object.hasOwn(rules, 'b6')) return true;
  return rules.b6 === true && rules.b6_brand === 'vivo' && rules.b6_contact_only === false;
}

export function canUseGroupProduct(rules: Record<string, unknown> | null | undefined,
  extra: Record<string, unknown> | null | undefined) {
  return canOfferGroupBenefit(rules) && (rules?.b6 !== true ||
    ((!extra?.commercial_brand || extra.commercial_brand === 'vivo') && !extra?.muerdeme_menu_entry_id));
}

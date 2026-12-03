// 账户类型：三个内置的（银行账户、投资、信用卡/负债）加上用户自己建的类型。
// 表单里用一个字符串表示选了哪一种：bank / investment / liability / g:<自建类型的 id>

export type AccountGroup = { id: string; name: string; icon: string };

export const BUILT_IN_TYPES = [
  { value: "bank", label: "🏦 银行账户" },
  { value: "investment", label: "📈 投资" },
  { value: "liability", label: "💳 信用卡 / 负债" },
];

export function typeOptions(groups: AccountGroup[]): { value: string; label: string }[] {
  return [...BUILT_IN_TYPES, ...groups.map((g) => ({ value: `g:${g.id}`, label: `${g.icon} ${g.name}` }))];
}

/** 一个资产账户现在是哪一种 */
export function assetTypeValue(asset: { category: string; group_id?: string | null }): string {
  if (asset.group_id) return `g:${asset.group_id}`;
  return asset.category === "investment" ? "investment" : "bank";
}

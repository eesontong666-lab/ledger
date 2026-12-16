// 月底（或看过去某个月）用账单数字写一两句人话。只讲数字里真的有的事。

export type RecapSlice = { label: string; amount: number };

function rm(amount: number): string {
  return `RM${Math.abs(amount).toLocaleString("en-MY", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function monthRecap(input: {
  monthLabel: string;
  spent: number;
  budget: number | null;
  categories: RecapSlice[];
  previousSpent: number | null;
}): string {
  const spent = Math.max(0, input.spent);
  const ranked = input.categories.filter((item) => item.amount > 0).sort((a, b) => b.amount - a.amount);
  const top = ranked[0];
  const second = ranked[1];
  const parts: string[] = [];

  if (spent <= 0) {
    return `${input.monthLabel}没有记到支出。`;
  }

  parts.push(`${input.monthLabel}花了 ${rm(spent)}`);
  if (input.budget != null && input.budget > 0) {
    const gap = input.budget - spent;
    if (gap >= 0) parts.push(`预算 ${rm(input.budget)}，还剩 ${rm(gap)}`);
    else parts.push(`预算 ${rm(input.budget)}，超出 ${rm(-gap)}`);
  }
  let sentence = `${parts.join("，")}。`;

  if (top) {
    const share = Math.round((top.amount / spent) * 100);
    sentence += `花得最多的是${top.label}，${rm(top.amount)}`;
    if (share >= 50) sentence += `，占了${share}%`;
    else if (second && top.amount < second.amount * 1.15) sentence += `，和${second.label}差不多`;
    sentence += "。";
  }

  if (input.budget != null && input.budget > 0) {
    const gap = input.budget - spent;
    if (gap >= input.budget * 0.1) sentence += "比预算少，这个月控制得不错。";
    else if (gap < 0) sentence += top ? `主要是${top.label}把支出拉高了。` : "比预算多。";
    else sentence += "和预算差不多，刚刚好。";
  } else if (input.previousSpent != null && input.previousSpent > 0) {
    const diff = spent - input.previousSpent;
    if (diff <= -1) sentence += `比上个月少花了 ${rm(-diff)}。`;
    else if (diff >= 1) sentence += `比上个月多花了 ${rm(diff)}。`;
    else sentence += "和上个月差不多。";
  }

  return sentence;
}

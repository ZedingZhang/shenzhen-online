/** 输入时保留焦点，方向键选中结果。输入法确认候选词时不能同时购买车票。 */
export function searchList(input: HTMLInputElement, list: HTMLElement, render: () => void) {
  let index = -1;
  function highlight(next: number) {
    const items = list.querySelectorAll('button:enabled');
    items[index]?.classList.remove('selected');
    index = next;
    items[index]?.classList.add('selected');
    items[index]?.scrollIntoView({ block: 'nearest' });
  }
  function refresh() {
    list.replaceChildren();
    render();
    list.scrollTop = 0;
    // 首项是买不起的车票时，不要自动选中下一站并误扣款。
    const first = list.querySelector('button');
    highlight(input.value.trim() && !first?.disabled ? 0 : -1);
  }
  input.oninput = refresh;
  input.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return;
    const items = list.querySelectorAll<HTMLButtonElement>('button:enabled');
    if (!items.length) return;
    if (e.key === 'Enter' && !e.repeat) {
      e.preventDefault();
      items[index]?.click();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      highlight(index < 0 ? (delta > 0 ? 0 : items.length - 1) : (index + delta + items.length) % items.length);
    }
  };
  refresh();
  return refresh;
}

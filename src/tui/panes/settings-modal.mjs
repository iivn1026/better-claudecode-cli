import { displayWidth, padRightWidth, truncateWidth } from '../../core/text.mjs';

export const SETTINGS_ITEMS = [
  {
    key: 'language',
    label: '界面语言',
    labelEn: 'Language',
    descEn: 'Change the better-claudecode-cli interface language',
    desc: '切换 better-claudecode-cli 界面语言',
    options: [
      { value: 'zh', label: '中文' },
      { value: 'en', label: 'English' },
    ],
  },
  {
    key: 'theme',
    label: '配色主题',
    labelEn: 'Theme',
    descEn: 'Apply a theme to all five panels',
    desc: '切换全部 5 个框的统一配色方案',
    options: [
      { value: 'tokyo-night', label: 'Tokyo Night' },
      { value: 'catppuccin', label: 'Catppuccin' },
      { value: 'nord', label: 'Nord' },
      { value: 'mono', label: '极简黑白', labelEn: 'Mono' },
    ],
  },
  {
    key: 'sidebarWidthPercent',
    label: '左右分栏比例',
    labelEn: 'Layout',
    descEn: 'Adjust the chat and sidebar widths',
    desc: '调整左侧对话区与右侧功能区的宽度比例',
    options: [
      { value: 40, label: '60 / 40' },
      { value: 35, label: '65 / 35' },
      { value: 30, label: '70 / 30' },
      { value: 45, label: '55 / 45' },
    ],
  },
  {
    key: 'topPercent', label: '右侧上下比例', labelEn: 'Vertical split',
    desc: 'F6 → 布局可预览、重置并保存', descEn: 'F6 → Layout to preview, reset and save',
    options: [52, 60, 70, 30, 40, 50].map(value => ({ value, label: value + ' / ' + (100 - value) })),
  },
  {
    key: 'borderStyle',
    label: '边框样式',
    labelEn: 'Borders',
    descEn: 'Choose a border for all panels',
    desc: '切换五个卡片外框的线条风格',
    options: [
      { value: 'rounded', label: '圆角 ╭─╮', labelEn: 'Rounded ╭─╮' },
      { value: 'square', label: '直角 ┌─┐', labelEn: 'Square ┌─┐' },
      { value: 'double', label: '双线 ╔═╗', labelEn: 'Double ╔═╗' },
    ],
  },
  {
    key: 'showResetRow',
    label: 'Claude 额度',
    labelEn: 'Claude quotas',
    descEn: 'Show remaining Claude Code usage and reset times',
    desc: '显示 Claude Code 剩余额度和重置时间',
    options: [
      { value: true, label: '开启', labelEn: 'On' },
      { value: false, label: '关闭', labelEn: 'Off' },
    ],
  },
  {
    key: 'showKeyHintRow',
    label: '显示底部按键提示',
    labelEn: 'Key hints',
    descEn: 'Show keyboard shortcuts below the metrics',
    desc: '在 3 栏最后一行显示简洁的操作按键说明',
    options: [
      { value: true, label: '开启', labelEn: 'On' },
      { value: false, label: '关闭', labelEn: 'Off' },
    ],
  },
  {
    key: 'cdMode',
    label: '目录切换行为 (Ctrl+G)',
    labelEn: 'Directory (Ctrl+G)',
    descEn: 'Choose the default action for Ctrl+G in Files',
    desc: '在目录树按 Ctrl+G 时的默认动作',
    options: [
      { value: 'ask', label: '每次询问', labelEn: 'Ask' },
      { value: 'reload', label: '直接重载进入', labelEn: 'New session' },
      { value: 'add-dir', label: '直接填入 /add-dir', labelEn: 'Insert /add-dir' },
    ],
  },
  {
    key: 'showHiddenFiles',
    label: '目录树默认显示隐藏文件',
    labelEn: 'Hidden files',
    descEn: 'Show hidden files and folders by default',
    desc: '控制以 . 开头的隐藏文件/目录是否默认可见',
    options: [
      { value: false, label: '关闭', labelEn: 'Off' },
      { value: true, label: '开启', labelEn: 'On' },
    ],
  },
];

export function cycleSettingValue(cfg, itemKey, delta = 1) {
  const item = SETTINGS_ITEMS.find(s => s.key === itemKey);
  if (!item) return cfg;
  const curIdx = item.options.findIndex(o => o.value === cfg[itemKey]);
  const baseIdx = curIdx >= 0 ? curIdx : 0;
  const nextIdx = (baseIdx + delta + item.options.length) % item.options.length;
  return { ...cfg, [itemKey]: item.options[nextIdx].value };
}

export function renderSettingsCard(state, width, height, theme) {
  const en = state.language === 'en';
  const items = state.settingsItems || SETTINGS_ITEMS;
  const cursor = Math.max(0, Math.min(items.length - 1, state.settingsCursor || 0));
  const lines = [
    theme.titleActive(en ? 'Settings · F6 Commands' : '设置 · F6 命令面板'),
    theme.muted('─'.repeat(Math.max(4, width))),
  ];

  const count = Math.max(1, height - 5);
  const first = Math.max(0, cursor - count + 1);
  items.slice(first, first + count).forEach((item, offset) => {
    const idx = first + offset;
    const opt = item.options.find(o => o.value === state[item.key]) || item.options[0];
    const selected = idx === cursor;
    const value = state[item.key];
    let optionLabel = en ? opt.labelEn || opt.label : opt.label;
    if (item.key === 'sidebarWidthPercent') optionLabel = (100 - value) + ' / ' + value;
    if (item.key === 'topPercent') optionLabel = value + ' / ' + (100 - value);
    const valTxt = `‹ ${optionLabel} ›`;
    const leftText = `${selected ? '▸ ' : '  '}${en ? item.labelEn : item.label}`;
    const labelWidth = Math.max(1, width - displayWidth(valTxt));
    const label = padRightWidth(truncateWidth(leftText, labelWidth - 1), labelWidth);
    lines.push(selected ? theme.highlightBg(label + valTxt) : theme.text(label) + theme.accent(valTxt));
  });

  const activeItem = items[cursor];
  while (lines.length < Math.max(2, height - 3)) {
    lines.push('');
  }
  lines.push(theme.muted('─'.repeat(Math.max(4, width))));
  lines.push(theme.muted(truncateWidth(en ? activeItem.descEn : activeItem.desc, width)));
  lines.push(en ? '↑↓ Select  ←→ Change  Esc Close' : `${theme.keycap('↑↓')} 选择  ${theme.keycap('←→ / Enter')} 修改  ${theme.keycap('Esc / F4')} 保存关闭`);

  return lines.slice(0, height);
}

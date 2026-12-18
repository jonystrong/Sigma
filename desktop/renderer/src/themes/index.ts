import autumn from './autumn.css?raw'
import starry from './dark-starry.css?raw'
import glass from './light-glass.css?raw'
import spring from './spring.css?raw'
import summer from './summer.css?raw'
import winter from './winter.css?raw'

/** 内置预设主题:与用户主题(~/.sigma/themes/*.css)共用同一套清洗与注入链路 */
interface ThemePreset {
  id: string
  label: string
  /** 标题栏菜单里的色板预览(任意 CSS background 值) */
  swatch: string
  css: string
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'spring',
    label: '春 · 樱语',
    swatch: 'linear-gradient(135deg, #f28bb4, #c9a7e0 50%, #9ad48e)',
    css: spring,
  },
  {
    id: 'summer',
    label: '夏 · 沧浪',
    swatch: 'linear-gradient(135deg, #35c2d6, #4c8ef7 50%, #7fd6a4)',
    css: summer,
  },
  {
    id: 'autumn',
    label: '秋 · 枫火',
    swatch: 'linear-gradient(135deg, #e8853d, #d9534f 50%, #e2b13c)',
    css: autumn,
  },
  {
    id: 'winter',
    label: '冬 · 霜雪',
    swatch: 'linear-gradient(135deg, #7ab8ff, #a8d8ff 50%, #e6f2ff)',
    css: winter,
  },
  {
    id: 'light-glass',
    label: '亮色玻璃',
    swatch: 'linear-gradient(135deg, #dcebff, #f3e9ff 50%, #e2f6ff)',
    css: glass,
  },
  {
    id: 'dark-starry',
    label: '暗色星空',
    swatch: 'linear-gradient(135deg, #0b1230, #5f6fd8 60%, #f0c36a)',
    css: starry,
  },
]

/** 按 id 取内置预设;用户主题文件不在此列 */
export function presetThemeOf(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find(preset => preset.id === id)
}

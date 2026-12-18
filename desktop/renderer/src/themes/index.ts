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
  css: string
}

export const THEME_PRESETS: ThemePreset[] = [
  { id: 'spring', label: '春 · 樱语', css: spring },
  { id: 'summer', label: '夏 · 沧浪', css: summer },
  { id: 'autumn', label: '秋 · 枫火', css: autumn },
  { id: 'winter', label: '冬 · 霜雪', css: winter },
  { id: 'light-glass', label: '亮色玻璃', css: glass },
  { id: 'dark-starry', label: '暗色星空', css: starry },
]

/** 按 id 取内置预设;用户主题文件不在此列 */
export function presetThemeOf(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find(preset => preset.id === id)
}

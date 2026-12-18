import { describe, expect, it } from 'vitest'
import { artifactKindOf, mediaKindOf } from './toolbar-utils'

describe('artifactKindOf', () => {
  it('页面按扩展名归类,大小写不敏感', () => {
    expect(artifactKindOf('D:/ws/demo.html')).toBe('page')
    expect(artifactKindOf('D:/ws/demo.htm')).toBe('page')
    expect(artifactKindOf('D:/ws/Demo.HTML')).toBe('page')
  })

  it('图片与视频按扩展名归类', () => {
    expect(artifactKindOf('D:/ws/a.PNG')).toBe('image')
    expect(artifactKindOf('D:/ws/chart.svg')).toBe('image')
    expect(artifactKindOf('D:/ws/demo.mp4')).toBe('video')
    expect(artifactKindOf('D:/ws/clip.WebM')).toBe('video')
  })

  it('其余文件归为代码(含无扩展名)', () => {
    expect(artifactKindOf('D:/ws/src/app.ts')).toBe('code')
    expect(artifactKindOf('D:/ws/README.md')).toBe('code')
    expect(artifactKindOf('D:/ws/Dockerfile')).toBe('code')
  })
})

describe('mediaKindOf', () => {
  it('图片与视频返回对应媒体类型', () => {
    expect(mediaKindOf('D:/ws/a.png')).toBe('image')
    expect(mediaKindOf('D:/ws/a.jpeg')).toBe('image')
    expect(mediaKindOf('D:/ws/demo.mp4')).toBe('video')
    expect(mediaKindOf('D:/ws/demo.mov')).toBe('video')
  })

  it('非媒体返回 null,走文本预览', () => {
    expect(mediaKindOf('D:/ws/app.ts')).toBeNull()
    expect(mediaKindOf('D:/ws/Dockerfile')).toBeNull()
    // mkv/avi 无法在 <video> 中解码,如实走二进制提示而不是假装是视频
    expect(mediaKindOf('D:/ws/demo.mkv')).toBeNull()
  })
})

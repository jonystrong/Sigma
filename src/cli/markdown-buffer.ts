/**
 * 流式渲染安全边界(避坑清单 1):按行缓冲,不把半行/半行内的围栏标记 flush 出去,
 * message_stop 时全量冲刷。渲染器不做 markdown 重排,该策略保证任何下行消费方
 * 都不会拿到被截断的表格行或围栏行。
 */
export class MarkdownSafeBuffer {
  private buffer = ''

  push(delta: string): string {
    this.buffer += delta
    const lastNewline = this.buffer.lastIndexOf('\n')
    if (lastNewline < 0)
      return ''
    const emit = this.buffer.slice(0, lastNewline + 1)
    this.buffer = this.buffer.slice(lastNewline + 1)
    return emit
  }

  flush(): string {
    const rest = this.buffer
    this.buffer = ''
    return rest
  }
}

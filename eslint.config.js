// @env node
import antfu from '@antfu/eslint-config'

export default antfu(
  {
    type: 'app',
    antislop: true,
  },
  {
    // 命令规格表与 CLI 是终端交互层,允许直接 console
    files: ['src/commands/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },
)

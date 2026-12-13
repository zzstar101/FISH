export default definePageConfig({
  navigationStyle: 'custom',
  navigationBarTitleText: '首页',
  backgroundColor: '#F7FAFF',
  // 下拉由页面自管的「内容层跟手下移 + 三点波动」接管（见 index.tsx onHomeTouch*），
  // 关掉原生下拉，避免整页（含 fixed 顶栏）被系统一起拖走、与自定义视觉打架。
  enablePullDownRefresh: false,
  enableShareAppMessage: true,
})

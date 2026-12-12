export default definePageConfig({
  navigationStyle: 'custom',
  navigationBarTitleText: '首页',
  backgroundColor: '#F7FAFF',
  enablePullDownRefresh: true,
  // 页面底色是近白的 #F7FAFF：'light' 会把原生加载点画成白色 → 看起来像「没有刷新」，
  // 必须用深色才可见。
  backgroundTextStyle: 'dark',
  enableShareAppMessage: true,
})

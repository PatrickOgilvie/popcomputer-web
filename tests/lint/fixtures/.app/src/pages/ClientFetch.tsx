export async function loadInBrowser(url: string) {
  await fetch(url)
  return new WebSocket('wss://browser.example/ws')
}

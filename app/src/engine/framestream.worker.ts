// framestream.ts 的 SharedWorker：第一条消息是 WebSocket 地址和开几条，后面每条是一帧像素，轮流发出去；对方每收下一帧回一条消息。
interface Scope { onconnect: ((e: { ports: MessagePort[] }) => void) | null }
type Msg = { url: string; lanes: number } | { px: ArrayBuffer } | { close: true };

(globalThis as unknown as Scope).onconnect = ({ ports }) => {
  const port = ports[0]!, socks: WebSocket[] = [];
  let n = 0;
  const open = (url: string) => {
    const ws = new WebSocket(url);
    ws.onopen = () => port.postMessage({ open: true });
    ws.onmessage = () => port.postMessage({ ack: true });
    ws.onclose = () => port.postMessage({ error: '收帧的一端断开了' });
    return ws;
  };
  port.onmessage = ({ data }: MessageEvent<Msg>) => {
    if ('url' in data) for (let i = 0; i < data.lanes; i++) socks.push(open(`${data.url}${data.url.includes('?') ? '&' : '?'}lane=${i}`));
    else if ('px' in data) {
      socks[n++ % socks.length]!.send(data.px); // （send 当场抄走，缓冲区可以还了）
      port.postMessage({ back: data.px }, [data.px]);
    } else { for (const ws of socks) { ws.onclose = null; ws.close(); } port.close(); }
  };
};

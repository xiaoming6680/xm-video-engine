// framepipe.ts 的 SharedWorker：第一条消息是 WebSocket 地址，后面每条是一帧像素，null 是关掉。对方每收下一帧回一个「一共收了几帧」。
interface Scope { onconnect: ((e: { ports: MessagePort[] }) => void) | null }

(globalThis as unknown as Scope).onconnect = ({ ports }) => {
  const port = ports[0]!;
  let ws: WebSocket | null = null;
  const connect = (url: string) => {
    ws = new WebSocket(url);
    ws.onopen = () => port.postMessage({ open: true });
    ws.onmessage = (e) => port.postMessage({ acked: Number(e.data) });
    ws.onclose = () => port.postMessage({ error: '收帧的一端断开了' });
  };
  port.onmessage = (e: MessageEvent<string | Uint8Array<ArrayBuffer> | null>) => {
    if (typeof e.data === 'string') connect(e.data);
    else if (e.data) ws?.send(e.data);
    else { if (ws) ws.onclose = null; ws?.close(); port.close(); }
  };
};

export class ProtocolScene {
  private frame = 0;
  private startedAt = 0;
  private readonly reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  constructor(private readonly canvas: HTMLCanvasElement) {}

  start(): void {
    this.stop();
    this.startedAt = performance.now();
    this.resize();
    if (this.reduced) this.draw(0.58);
    else this.frame = requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private readonly tick = (now: number): void => {
    if (!this.canvas.isConnected) {
      this.stop();
      return;
    }
    this.resize();
    this.draw(((now - this.startedAt) % 3200) / 3200);
    this.frame = requestAnimationFrame(this.tick);
  };

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(rect.width * dpr));
    const height = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  private draw(phase: number): void {
    const context = this.canvas.getContext("2d");
    if (!context) return;
    const width = this.canvas.width;
    const height = this.canvas.height;
    context.clearRect(0, 0, width, height);
    const destination = { x: width * 0.78, y: height * 0.5 };
    const sources = [0.16, 0.29, 0.42, 0.58, 0.71, 0.84].map((y, index) => ({
      x: width * (0.47 + (index % 2) * 0.05),
      y: height * y,
    }));
    context.lineWidth = Math.max(1, width / 1100);
    sources.forEach((source, index) => {
      const nodeWidth = Math.max(54, width * 0.09);
      const nodeHeight = Math.max(22, height * 0.035);
      context.fillStyle = "rgba(179,154,253,.08)";
      context.fillRect(source.x - nodeWidth / 2, source.y - nodeHeight / 2, nodeWidth, nodeHeight);
      context.strokeStyle = "rgba(179,154,253,.34)";
      context.strokeRect(source.x - nodeWidth / 2, source.y - nodeHeight / 2, nodeWidth, nodeHeight);
      context.fillStyle = "rgba(244,243,238,.62)";
      context.font = `${Math.max(8, width / 150)}px ui-monospace, monospace`;
      context.textAlign = "center";
      context.fillText(`ENC ${index + 1}`, source.x, source.y + 3);
      context.strokeStyle = "rgba(179,154,253,.46)";
      context.beginPath();
      context.moveTo(source.x, source.y);
      context.lineTo(destination.x, destination.y);
      context.stroke();
      const progress = (phase + index / sources.length) % 1;
      context.fillStyle = "#b39afd";
      context.beginPath();
      context.arc(
        source.x + (destination.x - source.x) * progress,
        source.y + (destination.y - source.y) * progress,
        Math.max(2, width / 360),
        0,
        Math.PI * 2,
      );
      context.fill();
    });
    const size = Math.max(38, width * 0.075);
    context.strokeStyle = "#b9ff4f";
    context.lineWidth = Math.max(2, width / 700);
    context.strokeRect(destination.x - size / 2, destination.y - size / 2, size, size);
    context.fillStyle = "#b9ff4f";
    context.font = `${Math.max(10, width / 95)}px ui-monospace, monospace`;
    context.textAlign = "center";
    context.fillText("1 AGGREGATE", destination.x, destination.y + 4);
  }
}

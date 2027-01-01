/** 所有声道的采样点统计。没有响度加权和门控，不是 LUFS 或真峰值。 */
export type PcmInspection = {
  /** 相对满幅的采样峰值（dBFS），全静音为 -Infinity。 */
  peakDbfs: number;
  /** 绝对值达到 0.999 的采样点数，按声道分别计数，不推断实际削波。 */
  nearClipSamples: number;
  /** 静音总段数，包含未列出的区间。 */
  silenceCount: number;
  /** 前 50 段静音，相对音轨可播放起点的秒数，右端不包含在区间中。 */
  silenceIntervals: {
    /** 静音起点，秒。 */
    start: number;
    /** 静音终点，秒。 */
    end: number;
  }[];
  /** 各声道 RMS 最大与最小之差（dB）。单声道或全静音为 null，单边无声为 Infinity。 */
  channelImbalanceDb: number | null;
};

/** 10 ms 窗内所有声道的峰值均不高于 -60 dBFS，持续至少半秒才记录。 */
export class PcmMeter {
  private readonly rate: number;
  private readonly power: Float64Array;
  private peak = 0;
  private nearClipSamples = 0;
  private silenceCount = 0;
  private intervals: PcmInspection["silenceIntervals"] = [];
  private quietFrom: number | null = null;
  private windowStart = 0;
  private windowPeak = 0;
  private windowIndex = 1;
  private nextBoundary: number;
  frames = 0;

  constructor(rate: number, channels: number) {
    this.rate = rate;
    this.power = new Float64Array(channels);
    this.nextBoundary = Math.round(rate / 100);
  }

  /** 逐批接收完整的交织 PCM 帧。跨批次延续当前窗口和静音段。 */
  add(data: Float32Array) {
    const channels = this.power.length;
    if (data.length % channels) throw new Error("Incomplete audio frame");
    for (let offset = 0; offset < data.length; offset += channels) {
      for (let channel = 0; channel < channels; channel++) {
        const amplitude = Math.abs(data[offset + channel]);
        if (!Number.isFinite(amplitude)) throw new Error("Invalid audio sample");
        this.power[channel] += amplitude * amplitude;
        if (amplitude >= 0.999) this.nearClipSamples++;
        this.windowPeak = Math.max(this.windowPeak, amplitude);
      }
      this.frames++;
      if (this.frames === this.nextBoundary) this.endWindow();
    }
  }

  private endWindow() {
    this.peak = Math.max(this.peak, this.windowPeak);
    if (this.windowPeak <= Math.fround(0.001)) this.quietFrom ??= this.windowStart;
    else this.endSilence(this.windowStart);
    this.windowPeak = 0;
    this.windowStart = this.frames;
    this.nextBoundary = Math.round((++this.windowIndex * this.rate) / 100);
  }

  private endSilence(end: number) {
    if (this.quietFrom !== null && end - this.quietFrom >= this.rate / 2) {
      this.silenceCount++;
      if (this.intervals.length < 50) {
        this.intervals.push({ start: this.quietFrom / this.rate, end: end / this.rate });
      }
    }
    this.quietFrom = null;
  }

  /** 各声道帧数相同，RMS 比值的平方即能量比，避免按包分别算分贝再求平均。 */
  finish(): PcmInspection {
    if (!this.frames) throw new Error("No decoded audio");
    if (this.windowStart < this.frames) this.endWindow();
    this.endSilence(this.frames);
    const loudest = Math.max(...this.power);
    const quietest = Math.min(...this.power);
    return {
      peakDbfs: 20 * Math.log10(this.peak),
      nearClipSamples: this.nearClipSamples,
      silenceCount: this.silenceCount,
      silenceIntervals: this.intervals,
      channelImbalanceDb:
        this.power.length < 2 || !loudest ? null : 10 * Math.log10(loudest / quietest),
    };
  }
}

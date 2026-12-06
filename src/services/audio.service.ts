import { Injectable, signal } from '@angular/core';

const VOLUME_KEY = 'randomizer:volume';

@Injectable({ providedIn: 'root' })
export class AudioService {
  private spinAudio: HTMLAudioElement | null = null;
  private endAudio: HTMLAudioElement | null = null;
  private lastTrack: string | null = null;
  private lastEndTrack: string | null = null;

  readonly volume = signal(this.readStoredVolume());

  setVolume(value: number): void {
    const v = Math.min(100, Math.max(0, Math.round(value)));
    this.volume.set(v);
    try { localStorage.setItem(VOLUME_KEY, String(v)); } catch { /* частный режим */ }
    if (this.spinAudio) this.spinAudio.volume = v / 100;
    if (this.endAudio) this.endAudio.volume = v / 100;
  }

  /** Запускает случайный трек прокрутки (без повтора подряд), играет по кругу. */
  playSpinMusic(tracks: string[]): void {
    this.stopSpinMusic();
    if (!tracks.length) return;

    let track = tracks[Math.floor(Math.random() * tracks.length)];
    if (tracks.length > 1 && track === this.lastTrack) {
      track = tracks[(tracks.indexOf(track) + 1) % tracks.length];
    }
    this.lastTrack = track;

    const audio = new Audio(`/roulette/${encodeURIComponent(track)}`);
    audio.loop = true;
    audio.volume = this.volume() / 100;
    this.spinAudio = audio;
    audio.play().catch(() => { /* автозапуск заблокирован — крутится молча */ });
  }

  stopSpinMusic(): void {
    if (this.spinAudio) {
      this.spinAudio.pause();
      this.spinAudio.currentTime = 0;
      this.spinAudio = null;
    }
  }

  /** Случайный звук остановки из RulettEnd* (без повтора подряд). */
  playEndSound(files: string[]): void {
    if (!files.length) return;

    let file = files[Math.floor(Math.random() * files.length)];
    if (files.length > 1 && file === this.lastEndTrack) {
      file = files[(files.indexOf(file) + 1) % files.length];
    }
    this.lastEndTrack = file;

    this.endAudio?.pause();
    const audio = new Audio(`/roulette/${encodeURIComponent(file)}`);
    audio.volume = this.volume() / 100;
    this.endAudio = audio;
    audio.play().catch(() => { /* игнорируем */ });
  }

  private readStoredVolume(): number {
    try {
      const v = Number(localStorage.getItem(VOLUME_KEY));
      return Number.isFinite(v) && v > 0 ? Math.min(100, v) : 70;
    } catch { return 70; }
  }
}
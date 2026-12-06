import argparse
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)

# portable python packages + model cache live inside the app folder
PYLIBS = os.path.join(APP, "tools", "py")
if os.path.isdir(PYLIBS) and PYLIBS not in sys.path:
    sys.path.insert(0, PYLIBS)
os.environ.setdefault("HF_HOME", os.path.join(APP, "tools", "models"))
os.environ.setdefault("HF_ENDPOINT", "https://hf-mirror.com")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")


def ffmpeg_path():
    p = os.path.join(APP, "tools", "ffmpeg.exe")
    return p if os.path.exists(p) else "ffmpeg"


def extract_audio(src, start, duration, out):
    cmd = [
        ffmpeg_path(), "-hide_banner", "-loglevel", "error", "-y",
        "-ss", str(start), "-t", str(duration), "-i", src,
        "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", out,
    ]
    subprocess.run(cmd, check=True)


def resolve_model(name):
    if os.path.isdir(name):
        return name, os.path.basename(name)
    local = os.path.join(APP, "tools", "models", f"faster-whisper-{name}")
    if os.path.isdir(local) and os.path.exists(os.path.join(local, "model.bin")):
        return local, name
    tiny = os.path.join(APP, "tools", "models", "faster-whisper-tiny")
    if os.path.isdir(tiny) and os.path.exists(os.path.join(tiny, "model.bin")):
        return tiny, "tiny"
    return name, name


def read_wav(path):
    import wave
    import numpy as np

    with wave.open(path, "rb") as w:
        channels = w.getnchannels()
        frames = w.readframes(w.getnframes())
    audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return audio


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--start", type=float, default=0)
    ap.add_argument("--duration", type=float, default=60)
    ap.add_argument("--model", default="small")
    ap.add_argument("--language", default=None)
    ap.add_argument("--prompt", default="")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    wav = tempfile.mktemp(suffix=".wav")
    try:
        extract_audio(args.input, args.start, args.duration, wav)

        from faster_whisper import WhisperModel

        model_path, model_used = resolve_model(args.model)
        model = WhisperModel(
            model_path,
            device="cpu",
            compute_type="int8",
            download_root=os.environ["HF_HOME"],
        )
        segments_iter, info = model.transcribe(
            read_wav(wav),
            language=args.language or None,
            word_timestamps=True,
            vad_filter=True,
            beam_size=5,
            condition_on_previous_text=False,
        )

        segs = []
        for s in segments_iter:
            words = [
                {
                    "start": round(w.start, 3),
                    "end": round(w.end, 3),
                    "word": w.word,
                    "p": round(float(getattr(w, "probability", 0) or 0), 3),
                }
                for w in (s.words or [])
            ]
            segs.append({
                "start": round(s.start, 3),
                "end": round(s.end, 3),
                "text": (s.text or "").strip(),
                "avg_logprob": round(float(getattr(s, "avg_logprob", 0) or 0), 3),
                "no_speech_prob": round(float(getattr(s, "no_speech_prob", 0) or 0), 3),
                "words": words,
            })

        text = " ".join(s["text"] for s in segs).strip()
        all_words = [w for s in segs for w in s["words"]]
        first = segs[0]["text"] if segs else ""
        hook = " ".join(first.split()[:10]).strip()

        result = {
            "language": info.language,
            "language_probability": round(float(info.language_probability), 3),
            "duration": round(args.duration, 2),
            "text": text,
            "segments": segs,
            "words": all_words,
            "suggested_caption": hook,
            "word_count": len(all_words),
            "model": model_used,
        }
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(result, fh, ensure_ascii=False, indent=1)

        print(json.dumps({
            "language": result["language"],
            "duration": result["duration"],
            "word_count": result["word_count"],
            "suggested_caption": result["suggested_caption"],
        }, ensure_ascii=False))
    finally:
        try:
            os.unlink(wav)
        except OSError:
            pass


if __name__ == "__main__":
    main()





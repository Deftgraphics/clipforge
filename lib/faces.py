import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
PYLIBS = os.path.join(APP, "tools", "py")
if os.path.isdir(PYLIBS) and PYLIBS not in sys.path:
    sys.path.insert(0, PYLIBS)

import cv2  # noqa: E402

MODEL = os.path.join(APP, "tools", "models", "face_detection_yunet_2023mar.onnx")


def detect(path, sample_count=24, max_seconds=0):
    if not os.path.exists(MODEL):
        raise RuntimeError("Face model missing: " + MODEL)

    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise RuntimeError("Cannot open video")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration = frames / fps if frames else 0.0
    if max_seconds:
        duration = min(duration, float(max_seconds))
    if duration <= 0:
        raise RuntimeError("Could not read duration")

    n = max(6, min(int(sample_count), 60))
    detector = None
    samples = []

    for i in range(n):
        t = duration * i / n
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * fps))
        ok, frame = cap.read()
        if not ok:
            continue
        h, w = frame.shape[:2]
        if detector is None:
            detector = cv2.FaceDetectorYN.create(MODEL, "", (w, h), 0.6, 0.3, 500)
            detector.setInputSize((w, h))
        try:
            _, faces = detector.detect(frame)
        except Exception:
            faces = None

        out = []
        if faces is not None:
            for row in faces:
                x, y, fw, fh = [float(v) for v in row[:4]]
                score = float(row[-1])
                area_ratio = (fw * fh) / float(w * h)
                ar = fw / max(1.0, fh)
                if area_ratio < 0.003 or area_ratio > 0.35:
                    continue
                if ar < 0.55 or ar > 1.9:
                    continue
                out.append({
                    "x": int(x), "y": int(y), "w": int(fw), "h": int(fh),
                    "area": int(fw * fh), "score": round(score, 3),
                })
        samples.append({"t": round(t, 2), "width": w, "height": h, "faces": out})

    cap.release()
    return {"duration": duration, "samples": samples}


def cluster(samples):
    W = next((s["width"] for s in samples if s["faces"]), 1920)
    H = next((s["height"] for s in samples if s["faces"]), 1080)
    items = []
    for s in samples:
        for f in s["faces"]:
            items.append({
                "t": s["t"],
                "cx": (f["x"] + f["w"] / 2.0) / W,
                "cy": (f["y"] + f["h"] / 2.0) / H,
                "x": f["x"], "y": f["y"], "w": f["w"], "h": f["h"], "area": f["area"],
            })

    clusters = []
    for it in items:
        hit = None
        for c in clusters:
            if abs(c["cx"] - it["cx"]) < 0.09 and abs(c["cy"] - it["cy"]) < 0.10:
                hit = c
                break
        if hit:
            hit["items"].append(it)
            hit["cx"] = sum(x["cx"] for x in hit["items"]) / len(hit["items"])
            hit["cy"] = sum(x["cy"] for x in hit["items"]) / len(hit["items"])
        else:
            clusters.append({"cx": it["cx"], "cy": it["cy"], "items": [it]})

    out = []
    for c in clusters:
        its = c["items"]
        if len(its) < 2:
            continue
        best = max(its, key=lambda x: x["area"])
        out.append({
            "hits": len(its),
            "start": round(min(x["t"] for x in its), 2),
            "end": round(max(x["t"] for x in its), 2),
            "previewTime": round(best["t"], 2),
            "x": int(sum(x["x"] for x in its) / len(its)),
            "y": int(sum(x["y"] for x in its) / len(its)),
            "w": int(sum(x["w"] for x in its) / len(its)),
            "h": int(sum(x["h"] for x in its) / len(its)),
        })
    out.sort(key=lambda r: (-r["hits"], -(r["w"] * r["h"])))
    return out[:4]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--samples", type=int, default=24)
    ap.add_argument("--max-seconds", type=int, default=0)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    data = detect(args.input, args.samples, args.max_seconds)
    regions = cluster(data["samples"])
    result = {
        "duration": round(data["duration"], 2),
        "sampled": len(data["samples"]),
        "detector": "yunet",
        "regions": regions,
        "samples": data["samples"],
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=1)
    print(json.dumps({"regions": len(regions), "sampled": len(data["samples"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()

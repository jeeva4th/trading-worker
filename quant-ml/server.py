import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import uvicorn
from fastapi import FastAPI
from pydantic import BaseModel

MODEL_PATH = Path(__file__).resolve().parent / "models" / "meta_model_latest.joblib"
REGIME_NAMES = {0: "TREND", 1: "CHOP", 2: "WHIPLASH"}

app = FastAPI(title="AetherQuant ML Entry Gate", version="1.0.0")
_bundle: Optional[Dict[str, Any]] = None


class PredictEntryRequest(BaseModel):
    distToVwapAtr: float = 0.0
    distToPocAtr: float = 0.0
    distToVahAtr: float = 0.0
    distToValAtr: float = 0.0
    fvgSizeAtr: float = 0.0
    sweepWickRatio: float = 0.0
    bodyDisplacementRatio: float = 0.0
    cvdDeltaSlope: float = 0.0
    imbalanceRatio: float = 0.0
    absorptionFlag: float = 0.0
    spreadBps: float = 1.5
    atrPercentile100: float = 50.0
    realizedVolRatio: float = 1.0
    kaufmanEfficiencyRatio: float = 0.5
    sessionCode: float = 0.0
    minutesToHighImpactNews: float = 1440.0


def load_bundle() -> Optional[Dict[str, Any]]:
    global _bundle
    if MODEL_PATH.exists():
        _bundle = joblib.load(MODEL_PATH)
    else:
        _bundle = None
    return _bundle


@app.on_event("startup")
def on_startup():
    load_bundle()


@app.get("/health")
def health():
    return {
        "ok": True,
        "modelLoaded": _bundle is not None,
        "version": _bundle.get("version") if _bundle else None,
        "modelPath": str(MODEL_PATH),
    }


@app.post("/reload")
def reload_model():
    b = load_bundle()
    return {"reloaded": b is not None, "version": b.get("version") if b else None}


@app.post("/predict-entry")
def predict_entry(req: PredictEntryRequest):
    t0 = time.perf_counter()
    if _bundle is None:
        load_bundle()
    if _bundle is None:
        return {
            "approve": False,
            "winProbability": 0.0,
            "conformalUncertainty": 1.0,
            "regimeState": "WHIPLASH",
            "recommendedSizeMultiplier": 0.0,
            "topDrivers": [{"feature": "model", "shapValue": -1.0, "direction": "MODEL_NOT_TRAINED"}],
            "latencyMs": round((time.perf_counter() - t0) * 1000.0, 3),
        }

    # 1. HMM Regime inference
    X_hmm = np.array([[req.realizedVolRatio, req.kaufmanEfficiencyRatio, req.atrPercentile100 / 100.0]], dtype=float)
    raw_state = int(_bundle["hmm"].predict(X_hmm)[0])
    mapped_state = _bundle["regime_map"].get(raw_state, 1)
    regime_state = REGIME_NAMES.get(mapped_state, "CHOP")

    # 2. Build feature vector matching training order
    feat_names: List[str] = _bundle["features"]
    req_dict = req.model_dump()
    req_dict["hmmState"] = float(mapped_state)
    X = np.array([[float(req_dict.get(name, 0.0)) for name in feat_names]], dtype=float)

    model = _bundle["model"]
    prob = float(model.predict_proba(X)[0, 1])

    conformal_q = float(_bundle.get("conformal_q", 0.45))
    margin = abs(2.0 * prob - 1.0)
    conformal_unc = float(np.clip(1.0 - margin * (1.0 - 0.3 * conformal_q), 0.0, 1.0))

    prob_thresh = float(_bundle.get("prob_threshold", 0.62))
    max_unc = float(_bundle.get("max_uncertainty", 0.88))

    approve = (prob >= prob_thresh) and (conformal_unc <= max_unc) and (regime_state != "WHIPLASH")

    if approve:
        # Scale 0.5x to 1.25x based on calibrated probability above threshold
        span = max(0.05, 1.0 - prob_thresh)
        norm = min(1.0, max(0.0, (prob - prob_thresh) / span))
        size_mult = round(0.75 + norm * 0.50, 3)  # 0.75x..1.25x (or 0.5..1.25)
        if conformal_unc > max_unc * 0.7:
            size_mult = round(max(0.5, size_mult * 0.8), 3)
    else:
        size_mult = 0.0

    # 3. Sub-millisecond C++ TreeSHAP via LightGBM pred_contrib=True
    top_drivers = []
    try:
        contrib = model.predict(X, pred_contrib=True)[0][:-1]  # last element is bias
        order = np.argsort(np.abs(contrib))[::-1][:3]
        for idx in order:
            val = float(contrib[idx])
            top_drivers.append({
                "feature": feat_names[idx],
                "shapValue": round(val, 4),
                "direction": "PRO_ENTRY" if val >= 0 else "ANTI_ENTRY",
            })
    except Exception:
        top_drivers = [{"feature": "probability", "shapValue": round(prob - prob_thresh, 4), "direction": "PRO_ENTRY" if approve else "ANTI_ENTRY"}]

    latency_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    return {
        "approve": bool(approve),
        "winProbability": round(prob, 4),
        "conformalUncertainty": round(conformal_unc, 4),
        "regimeState": regime_state,
        "recommendedSizeMultiplier": size_mult,
        "topDrivers": top_drivers,
        "latencyMs": latency_ms,
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=4570, log_level="warning")

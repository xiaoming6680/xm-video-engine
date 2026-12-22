"""Stem separation for audio/song.wav.

  python analysis/separate.py vocals   -> audio/stems/{vocals,instrumental}.wav   (MDX Kim_Vocal_2)
  python analysis/separate.py demucs   -> audio/stems4/{drums,bass,other,vocals}.wav (htdemucs_ft)

Models (~400 MB, downloaded on first use): $XM_MODELS, else this project's analysis/models if it has them, else
SHARED: the base engine's analysis/models (tools/new_project.py writes its path here), so every project reuses one
download. ffmpeg must be on PATH.
"""
import argparse
import os
import sys
import time
import types

SHARED = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "analysis", "models")  # (in the base engine itself: its own folder)
MODES = {  # what to run: output folder, model, the stems' file names
    "vocals": ("stems", "Kim_Vocal_2.onnx", {"Vocals": "vocals", "Instrumental": "instrumental"}),
    "demucs": ("stems4", "htdemucs_ft.yaml", {"Drums": "drums", "Bass": "bass", "Other": "other", "Vocals": "vocals"}),
}


def stub_imports():
    """torchvision's compiled ops don't match this torch build; onnx2torch only needs the import to succeed. demucs imports
    diffq at module load; it is only used by quantized checkpoints (htdemucs_ft is not)."""
    def unavailable(*a, **k):
        raise RuntimeError("torchvision op stubbed out")
    tv = types.ModuleType("torchvision")
    tv.ops = types.ModuleType("torchvision.ops")
    for n in ("nms", "roi_align", "roi_pool", "batched_nms", "deform_conv2d", "ps_roi_align", "ps_roi_pool"):
        setattr(tv.ops, n, unavailable)
    dq = types.ModuleType("diffq")
    for n in ("DiffQuantizer", "UniformQuantizer", "restore_quantized_state"):
        setattr(dq, n, unavailable)
    sys.modules.update({"torchvision": tv, "torchvision.ops": tv.ops, "diffq": dq})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mode", nargs="?", choices=list(MODES), default="vocals", help="vocals：人声和伴奏（默认）；demucs：鼓、贝斯、其他、人声")
    folder, model, names = MODES[ap.parse_args().mode]

    stub_imports()
    import numpy as np
    import soundfile as sf
    from audio_separator.separator import Separator

    root = os.getcwd()  # 项目根目录：脚本可以留在引擎里原地跑
    local = os.path.join(root, "analysis", "models")
    models = os.environ.get("XM_MODELS") or (local if os.path.isdir(local) and os.listdir(local) else SHARED)
    out = os.path.join(root, "audio", folder)
    os.makedirs(models, exist_ok=True)
    os.makedirs(out, exist_ok=True)

    t0 = time.time()
    sep = Separator(output_dir=out, model_file_dir=models, output_format="WAV")
    sep.load_model(model_filename=model)
    files = sep.separate(os.path.join(root, "audio", "song.wav"), names)
    print("done", files, "%.1fs" % (time.time() - t0))
    for f in files:
        d, sr = sf.read(os.path.join(out, f))
        print(f, sr, d.shape, "max %.3f rms %.4f" % (np.abs(d).max(), np.sqrt((d ** 2).mean())))


if __name__ == "__main__":
    main()

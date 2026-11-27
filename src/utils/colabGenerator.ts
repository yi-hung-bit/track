import type { CalibrationConfig, RoiBox } from '../types/tracker';

export interface ColabCellSpec {
  id: string;
  title: string;
  description: string;
  code: string;
}

export function generateColabCells(
  calibration: CalibrationConfig,
  roi: RoiBox,
  tStart: number,
  tEnd: number
): ColabCellSpec[] {
  const yTopPx = calibration.p1 && calibration.p2 ? Math.round(Math.min(calibration.p1.y, calibration.p2.y)) : 450;
  const yBottomPx = calibration.p1 && calibration.p2 ? Math.round(Math.max(calibration.p1.y, calibration.p2.y)) : 882;
  const scaleCm = Number(calibration.scaleCm.toFixed(2));
  const pxPerCm = Number(calibration.pixelsPerCm.toFixed(2));

  const cell1 = `import cv2
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
from google.colab import files

# 1. 上傳實驗影片 (.mp4 / .mov)
uploaded = files.upload()
video_path = list(uploaded.keys())[0]

def read_frame_upright(cap):
    ret, frame = cap.read()
    if not ret:
        return False, None
    h, w = frame.shape[:2]
    if w > h:
        frame = cv2.rotate(frame, cv2.ROTATE_90_CLOCKWISE)
    return True, frame

cap = cv2.VideoCapture(video_path)
fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
print(f"FPS = {fps:.2f}, 總影格 = {total_frames}, 時長 = {total_frames/fps:.2f} s")

# 預覽 t = 0.05s 有捲尺的校正畫面
cap.set(cv2.CAP_PROP_POS_FRAMES, int(0.05 * fps))
ret, cal_frame = read_frame_upright(cap)
cap.release()

plt.figure(figsize=(7, 10))
plt.imshow(cv2.cvtColor(cal_frame, cv2.COLOR_BGR2RGB))
plt.xlim(100, 420)
plt.ylim(950, 350)
plt.yticks(np.arange(350, 951, 25))
plt.xticks(np.arange(100, 421, 25))
plt.grid(color="cyan", linestyle="--", linewidth=0.6, alpha=0.7)
plt.title("捲尺校正參考圖 (Y 軸為像素座標)")
plt.xlabel("X (px)")
plt.ylabel("Y (px)")
plt.show()`;

  const cell2 = `# === 比例尺與追蹤區域參數 (已同步網頁校正設定) ===
Y_TOP_PX = ${yTopPx}
Y_BOTTOM_PX = ${yBottomPx}
SCALE_CM = ${scaleCm}
PIXELS_PER_CM = ${pxPerCm}  # 1 cm ≈ ${pxPerCm} px

ROI_X1, ROI_X2 = ${Math.round(roi.x1)}, ${Math.round(roi.x2)}
ROI_Y1, ROI_Y2 = ${Math.round(roi.y1)}, ${Math.round(roi.y2)}

# 確認 t = 3.0s 尺靜止時，紅色追蹤框是否正確框住尺的一端
cap = cv2.VideoCapture(video_path)
cap.set(cv2.CAP_PROP_POS_FRAMES, min(total_frames - 1, int(3.0 * fps)))
ret, ref_frame = read_frame_upright(cap)
cap.release()

plt.figure(figsize=(8, 6))
plt.imshow(cv2.cvtColor(ref_frame, cv2.COLOR_BGR2RGB))
rect = plt.Rectangle((ROI_X1, ROI_Y1), ROI_X2 - ROI_X1, ROI_Y2 - ROI_Y1,
                     edgecolor="red", facecolor="none", linewidth=2)
plt.gca().add_patch(rect)
plt.xlim(120, 560)
plt.ylim(1080, 620)
plt.title("確認紅色追蹤框涵蓋尺端與振動區間")
plt.xlabel("X (px)")
plt.ylabel("Y (px)")
plt.show()`;

  const cell3 = `# === 逐格次像素追蹤 + 繪製位置-時間圖 + 匯出 CSV ===
T_START = ${tStart.toFixed(2)}
T_END = ${tEnd.toFixed(2)}

start_frame = max(0, int(T_START * fps))
end_frame = min(total_frames, int(T_END * fps))

cap = cv2.VideoCapture(video_path)
cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

records = []
prev_y = None

for f_idx in range(start_frame, end_frame):
    ret, frame = read_frame_upright(cap)
    if not ret:
        break

    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    roi = gray[ROI_Y1:ROI_Y2, ROI_X1:ROI_X2].astype(np.float32)

    profile = np.median(roi, axis=1)
    bg_level = np.percentile(profile, 85)
    darkness = np.maximum(0.0, bg_level - profile)

    y_indices = np.arange(ROI_Y1, ROI_Y2, dtype=np.float32)
    if prev_y is not None:
        mask_window = np.abs(y_indices - prev_y) <= 45
        search_darkness = darkness * mask_window
        if np.max(search_darkness) > 15:
            darkness = search_darkness

    max_d = np.max(darkness)
    if max_d > 10:
        weights = np.where(darkness >= 0.55 * max_d, darkness, 0.0)
        y_pos = float(np.sum(y_indices * weights) / np.sum(weights))
        prev_y = y_pos
    else:
        y_pos = prev_y if prev_y is not None else np.nan

    records.append({"frame": f_idx, "time_s": f_idx / fps, "y_px": y_pos})

cap.release()
df = pd.DataFrame(records)

# 以第 2~4 秒靜止段為平衡零點 (向上為正)
eq_mask = (df["time_s"] >= 2.0) & (df["time_s"] <= 4.0)
y_eq = df.loc[eq_mask, "y_px"].median() if eq_mask.any() else df["y_px"].iloc[:15].median()
df["y_cm"] = (y_eq - df["y_px"]) / PIXELS_PER_CM

fig, axes = plt.subplots(2, 1, figsize=(12, 7))
axes[0].plot(df["time_s"], df["y_cm"], color="#2563eb", linewidth=1.3)
axes[0].axhline(0, color="gray", linestyle="--", linewidth=0.8)
axes[0].set_title("Ruler Tip Displacement vs. Time")
axes[0].set_xlabel("Time (s)")
axes[0].set_ylabel("y (cm, up = +)")
axes[0].grid(True, alpha=0.3)

zoom = df[(df["time_s"] >= 4.5) & (df["time_s"] <= 10.5)]
if not zoom.empty:
    axes[1].plot(zoom["time_s"], zoom["y_cm"], "o-", markersize=3, color="#dc2626", linewidth=1.2)
    axes[1].axhline(0, color="gray", linestyle="--", linewidth=0.8)
    axes[1].set_title("Zoomed Oscillation (4.5s - 10.5s)")
    axes[1].set_xlabel("Time (s)")
    axes[1].set_ylabel("y (cm, up = +)")
    axes[1].grid(True, alpha=0.3)

plt.tight_layout()
plt.show()

csv_name = "ruler_position_vs_time.csv"
df.to_csv(csv_name, index=False, encoding="utf-8-sig")
files.download(csv_name)`;

  const cell4 = `# === 選用：輸出含追蹤紅點標記的確認影片 ===
out_path = "tracked_ruler.mp4"
cap = cv2.VideoCapture(video_path)
ret, sample = read_frame_upright(cap)
h, w = sample.shape[:2]
cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

out = cv2.VideoWriter(out_path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
x_center = (ROI_X1 + ROI_X2) // 2

for _, row in df.iterrows():
    ret, frame = read_frame_upright(cap)
    if not ret:
        break
    cv2.rectangle(frame, (ROI_X1, ROI_Y1), (ROI_X2, ROI_Y2), (255, 180, 0), 2)
    if not np.isnan(row["y_px"]):
        y_int = int(round(row["y_px"]))
        cv2.circle(frame, (x_center, y_int), 6, (0, 0, 255), -1)
        cv2.putText(frame, f"t={row['time_s']:.2f}s y={row['y_cm']:+.2f}cm",
                    (28, 56), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (0, 0, 255), 2)
    out.write(frame)

cap.release()
out.release()
files.download(out_path)`;

  return [
    {
      id: 'cell-1',
      title: '01. 上傳影片與捲尺校正預覽',
      description: '自動處理直拍影片旋轉方向，並繪製含像素格線的捲尺參考圖。',
      code: cell1,
    },
    {
      id: 'cell-2',
      title: '02. 比例尺換算與追蹤框驗證',
      description: '套用網頁端設定的 PIXELS_PER_CM 與 ROI 範圍並顯示確認圖。',
      code: cell2,
    },
    {
      id: 'cell-3',
      title: '03. 逐格次像素追蹤、繪圖與 CSV 下載',
      description: '以水平中位數與亮度加權質心計算每秒位移 y(t) 並下載數據。',
      code: cell3,
    },
    {
      id: 'cell-4',
      title: '04. 輸出標記追蹤影片 (選用)',
      description: '將追蹤點與位移讀數疊加至原影片並下載確認。',
      code: cell4,
    },
  ];
}

export function buildIpynbJson(cells: ColabCellSpec[]): string {
  const nb = {
    nbformat: 4,
    nbformat_minor: 0,
    metadata: {
      colab: {
        provenance: [],
        toc_visible: true,
      },
      kernelspec: {
        name: 'python3',
        display_name: 'Python 3',
      },
      language_info: {
        name: 'python',
      },
    },
    cells: [
      {
        cell_type: 'markdown',
        metadata: {},
        source: [
          '# Cantilever Ruler Tip Tracker (尺端位移追蹤)\n',
          '\n',
          '由 Cantilever Tracker 匯出，依序執行下方儲存格即可完成追蹤與 CSV 下載。\n',
        ],
      },
      ...cells.flatMap((c) => [
        {
          cell_type: 'markdown',
          metadata: {},
          source: [`### ${c.title}\n`, `${c.description}\n`],
        },
        {
          cell_type: 'code',
          execution_count: null,
          metadata: {},
          outputs: [],
          source: c.code.split('\n').map((line, i, arr) => (i < arr.length - 1 ? line + '\n' : line)),
        },
      ]),
    ],
  };

  return JSON.stringify(nb, null, 2);
}

# Plan: trạng thái job trên bảng Vocab Trainer theo thời gian thực

## TL;DR

- **Vấn đề:** bảng danh sách trainer chỉ làm mới mỗi 5 giây bằng `router.refresh()`, và chỉ khi có dòng đang chạy. Trạng thái có thể trễ tới 5 giây. Mỗi lần làm mới tải lại cả trang.
- **Cách sửa:** BE phát sự kiện socket `vocab-trainer:job-changed` tới room `user-<id>` khi job đổi trạng thái. FE nghe sự kiện và làm mới bảng. Giữ polling 5 giây làm dự phòng.
- **Không làm:** SSE, đổi giao diện cột Status, đổi luật Pass, sửa dòng dữ liệu cũ "test audio".

## Yêu cầu và cách đáp ứng

| Yêu cầu                               | Cách đáp ứng                            | Bước       |
| ------------------------------------- | --------------------------------------- | ---------- |
| Trạng thái đổi ngay, không chờ 5 giây | BE phát sự kiện khi job đổi trạng thái  | B1, B2, F1 |
| User không phải reload                | FE nghe sự kiện và gọi làm mới          | F1         |
| Không mất cập nhật khi socket rớt     | Giữ polling 5 giây khi có job đang chạy | F2         |
| Chỉ gửi cho đúng user                 | Phát tới room `user-<id>`               | B1         |
| Không đổi hành vi job                 | Chỉ thêm phát sự kiện, không đổi logic  | B2         |

## Hiện trạng (đã đọc code)

- `VocabTrainerList.tsx` dòng 359–366: `setInterval(router.refresh, 5000)` khi có job đang chạy.
- `trainer-job-status.ts` dòng 83–86: job được coi là đang chạy khi trạng thái là `queued`, `creating`, `generating` hoặc `grading`.
- `notification.gateway.ts`: đã có `joinUserRoom` (dòng 73) và `sendToUser` (dòng 64). Các hàm `emit...Progress` đang gửi tới `user-<id>`.
- `ai-job-dispatcher.service.ts`: có `submit` (dòng 88), `beginRun` (dòng 191), `finishJob` (dòng 129). Đây là các điểm đổi trạng thái chính.

## Trạng thái (cập nhật 2026-12-25)

| Phần                       | Trạng thái             | Ghi chú                                                                |
| -------------------------- | ---------------------- | ---------------------------------------------------------------------- |
| B1 gateway                 | Xong, chưa commit      | `emitTrainerJobChanged` trong `notification.gateway.ts`                |
| B2 dispatcher              | Xong, chưa commit      | Phát `queued`, `running`, `ended` trong `ai-job-dispatcher.service.ts` |
| F1, F2 FE                  | Xong, chưa commit (FE) | FE bỏ qua payload và state                                             |
| Test BE                    | Pass                   | Spec mới 4 test; full Jest 179 suite, 0 fail                           |
| Test live trên trình duyệt | Chưa làm               | Cần BE chạy ở `localhost:3000` và user đăng nhập                       |

## Contract

- **Namespace:** `/notification`. Room: `user-<userId>`.
- **Event:** `vocab-trainer:job-changed`.
- **Payload:** `{ trainerId, jobType, state }`.
- **`state`:** `queued` | `running` | `ended`. Lỗi được gộp vào `ended`, không có `failed` riêng.

## Các bước

### B1. Thêm hàm phát sự kiện trong gateway

- **Làm:** `emitTrainerJobChanged(userId, payload)` trong `NotificationGateway`, gửi `vocab-trainer:job-changed` tới `user-<userId>`.
- **Done when:** gọi hàm thì socket của đúng user nhận sự kiện.
- **Verify:** chưa có unit test riêng cho gateway. Spec dispatcher kiểm tra hàm được gọi đúng user và payload. Test room thật cần chạy live.

### B2. Phát sự kiện tại các điểm đổi trạng thái

- **Làm:**
    - `queued`: trong `submit`, sau khi job vào hàng đợi Redis.
    - `running`: trong `startAdmitted`, sau khi `addToBull` thành công. Không phát nếu Bull từ chối.
    - `ended`: trong `finishJob` (xong hoặc lỗi), và trong `cancel` (hủy job đang chờ hoặc đang chạy).
- **Done when:** mỗi job phát `queued`, rồi `running`, rồi `ended`. Job không vào được Bull không có `running`.
- **Verify:** `ai-job-dispatcher.notify.spec.ts` (4 test, pass).
- **Lưu ý:** phát sau khi trạng thái đã lưu. Các chỗ gọi `submit` không nằm trong DB transaction, nên không có rủi ro phát trước khi commit.

### F1. Nghe sự kiện trong bảng

- **Làm:** trong `VocabTrainerList`, đăng ký `vocab-trainer:job-changed` khi mount và hủy khi unmount. Khi có sự kiện thì gọi `router.refresh()`.
- **Done when:** nhận sự kiện thì bảng cập nhật, không cần reload.
- **Verify:** vitest với socket giả; browser: tạo trainer và xem trạng thái đổi.

### F2. Giữ polling dự phòng

- **Làm:** giữ `setInterval` 5 giây khi `hasActiveJob`.
- **Done when:** khi socket rớt, bảng vẫn cập nhật trong 5 giây.
- **Verify:** vitest với socket tắt.

### QA trên trình duyệt

- Tạo một trainer. Trạng thái phải đổi `Queued` → `Creating`/`Generating` → kết quả, không cần reload.
- Ngắt mạng một lúc rồi bật lại. Bảng vẫn phải cập nhật.

## Không đổi

- SSE và module SSE hiện có.
- Luật đếm Pass, job queue, timeout.
- Giao diện cột Status và các nút hành động.
- Trang exam (vẫn dùng socket riêng).
- Dòng dữ liệu "test audio" trên dev (cần quyết định riêng).

## Câu hỏi mở

1. ~~Phát ở dispatcher hay ở processor?~~ **Đã chốt:** dispatcher (một chỗ, không sửa processor).
2. ~~Sự kiện chỉ báo hay kèm dữ liệu?~~ **Đã chốt:** kèm `trainerId`, `jobType`, `state`. FE bỏ qua các trường này và luôn làm mới cả danh sách.
3. ~~Giữ polling 5 giây?~~ **Đã chốt:** giữ, FE giữ `setInterval` khi có job đang chạy.
4. **Mở:** khi socket kết nối lại, FE có làm mới một lần không? FE chưa báo đã làm. Cần hỏi FE.

## Cách kiểm tra

- **BE:** unit test gateway; spec dispatcher và processor; `npx tsc --noEmit`; `npx jest` toàn bộ.
- **FE:** `npx vitest run`; `npm run check:types`; lint.
- **E2E:** test trên trình duyệt theo phần QA ở trên.

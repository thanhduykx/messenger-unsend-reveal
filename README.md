# Messenger Unsend Reveal (MV3)

Tiện ích mở rộng Chrome (**Manifest V3**) giúp **lưu đệm cục bộ và hiển thị lại tin nhắn đã bị thu hồi (unsent)** trên **Facebook** & **Messenger** — hỗ trợ toàn diện cả **Lightspeed WebSocket** lẫn **Mã hóa đầu cuối (E2EE)**.

## Tính năng nổi bật

- **Đa tầng bắt tin nhắn (Multi-Layer Capture)**:
  1. **Lightspeed WebSocket & GraphQL**: Giải mã trực tiếp các procedure Lightspeed (`verifyContactRowExists`, `insertMessage`, `upsertMessage`, `insertBlobAttachment`, `insertStickerAttachment`, `insertXmaAttachment`, `deleteThenInsertMessage`), tự động phân biệt *chỉnh sửa tin nhắn* và *thu hồi tin nhắn*, giải mã link bọc `l.facebook.com/l.php`.
  2. **E2EE Media Blob Survival**: Bắt `URL.createObjectURL` & trì hoãn `URL.revokeObjectURL` để chuyển đổi ảnh, sticker, ghi âm, video E2EE sang dữ liệu cục bộ trước khi Messenger giải phóng bộ nhớ.
  3. **IndexedDB Passive Inspector & `requireLazy` Hook**: Giám sát ghi nhận tin nhắn từ client-side DB và component `MWV2ChatUnsentMessage.react`.
  4. **React Fiber + MutationObserver + Tier-3 Neighbor Fallback**: Khớp tin nhắn theo `messageId` (Tier 1), `offlineThreadingId` (Tier 2), và vị trí neo hàng xóm / unmount rescue (Tier 3) khi E2EE thay thế node DOM.
- **Hiển thị trực tiếp trong khung chat**:
  - Tự động chèn thẻ nội dung gốc ngay dưới bong bóng *"đã thu hồi một tin nhắn"* (tự nhận diện Light/Dark mode).
  - Hỗ trợ xem lịch sử chỉnh sửa, sao chép nhanh, phóng to ảnh (Lightbox) và tải xuống ảnh / file ghi âm.
- **Popup Dashboard 3 tab**:
  - **Đã thu hồi**: Tìm kiếm, lọc theo loại (Văn bản, Ảnh/Sticker, Ghi âm), xóa từng mục.
  - **Bộ nhớ tạm**: Thống kê tổng số tin, dung lượng lưu trữ IndexedDB.
  - **Cài đặt**: Bật/tắt inline reveal, lưu đệm media E2EE, thông báo góc màn hình, giới hạn lưu trữ, **Xuất / Nhập JSON**, xóa toàn bộ lịch sử.
- **100% Cục bộ & An toàn**: Không gửi dữ liệu ra ngoài, không đọc/scrape token, không `innerHTML` với dữ liệu tin nhắn.

## Cài đặt (Load Unpacked)

1. Tải hoặc clone repository này về máy.
2. Mở Chrome / Edge / Brave / Cốc Cốc và truy cập `chrome://extensions`.
3. Bật **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
4. Nhấn **Load unpacked (Tải tiện ích đã giải nén)** và chọn thư mục `messenger-unsend-reveal`.
5. Tải lại (`F5`) tab `messenger.com` hoặc `facebook.com` đang mở.

## Kiểm thử (Tests)

```bash
node tests/verify_extension.js
```

## Lưu ý

- Extension chỉ có thể khôi phục những tin nhắn **xuất hiện sau khi bạn đã cài đặt** và mở tab Facebook/Messenger lúc tin nhắn đó được gửi đến.


<!-- thanhduykx-authorship -->
## Authorship & Copyright

**Thanh Duy-Steve Author** · [@thanhduykx](https://github.com/thanhduykx)

Attribution and copyright information for original contributions is available in [AUTHORSHIP.md](AUTHORSHIP.md).

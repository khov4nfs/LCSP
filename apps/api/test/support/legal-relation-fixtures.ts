import type { StructuralSourceDocument } from "../../src/modules/legal-source/domain/document-graph.js";

/** Excerpts of real LCSP-402 corpus laws and decrees, shaped like ingestion output (one text page each). */
export function doc(
  documentId: string,
  title: string,
  text: string,
): StructuralSourceDocument {
  return {
    documentId,
    title,
    sourceSha256: `hash-${documentId}`,
    snapshotPath: `${documentId}.txt`,
    extraction: { pages: [text], pageCount: 1 },
    chunks: [],
  };
}

export const law71 = doc(
  "law-71",
  "Luật số 71/2025/QH15 Luật Công nghiệp công nghệ số",
  [
    "Luật số: 71/2025/QH15",
    "LUẬT",
    "CÔNG NGHIỆP CÔNG NGHỆ SỐ",
    "Căn cứ Hiến pháp nước Cộng hòa xã hội chủ nghĩa Việt Nam;",
    "Quốc hội ban hành Luật Công nghiệp công nghệ số.",
    "Chương I",
    "NHỮNG QUY ĐỊNH CHUNG",
    "Điều 3. Giải thích từ ngữ",
    "1. Công nghệ số là tập hợp phương pháp.",
    "9. Trí tuệ nhân tạo là hệ thống dựa trên máy.",
    "Điều 4. Chính sách của Nhà nước",
    "1. Nhà nước khuyến khích.",
    "7. Nhà nước phát triển trí tuệ nhân tạo.",
    "Điều 10. An toàn",
    "1. Bảo đảm an toàn thông tin mạng, an ninh mạng.",
    "Điều 12. Nghĩa vụ",
    "1. Tuân thủ pháp luật.",
    "6. Nghĩa vụ về trí tuệ nhân tạo.",
    "Điều 25. Quản lý",
    "1. Quản lý theo quy định:",
    "a) Bảo đảm an toàn thông tin.",
    "Chương III",
    "QUẢN LÝ",
    "Điều 33. Quản lý nhà nước",
    "1. Chính phủ thống nhất quản lý.",
    "Điều 34. Trách nhiệm",
    "1. Bộ trưởng chịu trách nhiệm.",
    "2. Trách nhiệm cụ thể:",
    "a) Điểm a.",
    "đ) Điểm đ về trí tuệ nhân tạo.",
    "Chương IV",
    "TRÍ TUỆ NHÂN TẠO",
    "Điều 41. Nguyên tắc phát triển",
    "1. Phục vụ con người.",
    "Điều 42. Quản lý rủi ro",
    "1. Phân loại rủi ro.",
  ].join("\n"),
);

export const law134 = doc(
  "law-134",
  "Luật số 134/2025/QH15 Luật Trí tuệ nhân tạo",
  [
    "Luật số: 134/2025/QH15",
    "LUẬT",
    "TRÍ TUỆ NHÂN TẠO",
    "Căn cứ Hiến pháp nước Cộng hòa xã hội chủ nghĩa Việt Nam;",
    "Quốc hội ban hành Luật Trí tuệ nhân tạo.",
    "Chương I",
    "QUY ĐỊNH CHUNG",
    "Điều 8. Cổng thông tin",
    "4. Chính phủ quy định cơ chế vận hành.",
    "Điều 9. Phân loại rủi ro",
    "1. Hệ thống được phân loại theo mức độ rủi ro.",
    "Điều 10. Thông báo",
    "1. Nhà cung cấp thông báo trước khi đưa vào sử dụng.",
    "Chương VIII",
    "ĐIỀU KHOẢN THI HÀNH",
    "Điều 33. Bãi bỏ một số chương, điều, khoản, điểm của Luật Công nghiệp",
    "công nghệ số số 71/2025/QH15",
    "Bãi bỏ khoản 9 Điều 3, khoản 7 Điều 4, khoản 6 Điều 12, điểm đ khoản 2",
    "Điều 34 và Chương IV của Luật Công nghiệp công nghệ số.",
    "Điều 34. Hiệu lực thi hành",
    "Luật này có hiệu lực thi hành từ ngày 01 tháng 3 năm 2026.",
  ].join("\n"),
);

export const law116 = doc(
  "law-116",
  "Luật số 116/2025/QH15 Luật An ninh mạng",
  [
    "Luật số: 116/2025/QH15",
    "LUẬT",
    "AN NINH MẠNG",
    "Căn cứ Hiến pháp nước Cộng hòa xã hội chủ nghĩa Việt Nam;",
    "Quốc hội ban hành Luật An ninh mạng.",
    "Chương VIII",
    "ĐIỀU KHOẢN THI HÀNH",
    "Điều 43. Sửa đổi, bổ sung một số điều của các luật có liên quan",
    "4. Thay thế, bãi bỏ một số cụm từ của Luật Công nghiệp công nghệ số số 71/2025/QH15 như sau:",
    "a) Thay thế cụm từ “an toàn thông tin” bằng cụm từ “an ninh mạng” tại điểm a khoản 1 Điều 25;",
    "b) Bãi bỏ cụm từ “an toàn thông tin mạng,” tại Điều 10.",
  ].join("\n"),
);

export const decree142 = doc(
  "decree-142",
  "Nghị định số 142/2026/NĐ-CP",
  [
    "Số: 142/2026/NĐ-CP",
    "NGHỊ ĐỊNH",
    "Quy định chi tiết một số điều và biện pháp thi hành",
    "Luật Trí tuệ nhân tạo",
    "Căn cứ Luật Tổ chức Chính phủ số 63/2025/QH15;",
    "Căn cứ Luật Trí tuệ nhân tạo số 134/2025/QH15;",
    "Chính phủ ban hành Nghị định quy định chi tiết một số điều và biện pháp thi hành Luật Trí tuệ nhân tạo.",
    "Chương I",
    "QUY ĐỊNH CHUNG",
    "Điều 1. Phạm vi điều chỉnh",
    "1. Nghị định này quy định chi tiết một số điều của Luật Trí tuệ nhân tạo bao gồm:",
    "a) Khoản 4 Điều 8 về cơ chế vận hành;",
    "b) Điều 9 về phân loại mức độ rủi ro;",
    "Điều 2. Thông báo",
    "1. Theo quy định tại khoản 1 Điều 10 của Luật Trí tuệ nhân tạo, hệ thống phải thông báo.",
  ].join("\n"),
);

export const decree356 = doc(
  "decree-356",
  "Nghị định số 356/2025/NĐ-CP",
  [
    "Số: 356/2025/NĐ-CP",
    "NGHỊ ĐỊNH",
    "Quy định chi tiết một số điều và biện pháp thi hành Luật Bảo vệ dữ liệu cá nhân",
    "Căn cứ Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15;",
    "Chính phủ ban hành Nghị định.",
    "Chương I",
    "QUY ĐỊNH CHUNG",
    "Điều 1. Phạm vi",
    "1. Nghị định này quy định chi tiết.",
    "Chương V",
    "ĐIỀU KHOẢN THI HÀNH",
    "Điều 40. Hiệu lực thi hành",
    "2. Nghị định số 13/2023/NĐ-CP ngày 17 tháng 4 năm 2023 của Chính phủ về bảo vệ dữ liệu cá nhân hết hiệu lực kể từ ngày Nghị định này có hiệu lực thi hành.",
  ].join("\n"),
);

export const decree13 = doc(
  "decree-13",
  "Nghị định số 13/2023/NĐ-CP",
  [
    "Số: 13/2023/NĐ-CP",
    "NGHỊ ĐỊNH",
    "Về bảo vệ dữ liệu cá nhân",
    "Căn cứ Luật Tổ chức Chính phủ số 63/2025/QH15;",
    "Chương I",
    "QUY ĐỊNH CHUNG",
    "Điều 1. Phạm vi",
    "1. Quy định chung.",
  ].join("\n"),
);

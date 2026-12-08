export interface AdminAiCollectionRecord {
  key: string;
  name: string;
  detail: string;
  enabled: boolean;
}
export interface AdminAiRecordListProps {
  records: readonly AdminAiCollectionRecord[];
  onEdit: (key: string) => void;
}

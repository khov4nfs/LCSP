export type SignUpResponse = {
  user_id: string;
  verification_required: true;
  expires_at: string;
  correlationId: string;
};

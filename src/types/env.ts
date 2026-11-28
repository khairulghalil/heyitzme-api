export interface Env {
	ENV: 'development' | 'production';
	SUPABASE_URL: string;
	SUPABASE_SECRET_KEY: string;
	JWT_SECRET: string;
	JWT_EXPIRES_IN: string;
	PROFILE_IMAGES: R2Bucket;
	BILLPLZ_BASE_URL: string;
	BILLPLZ_COLLECTION_ID: string;
	BILLPLZ_SECRET_KEY: string;
	BILLPLZ_X_SIGNATURE_KEY: string;
	BILLPLZ_CALLBACK_URL: string;
	BILLPLZ_REDIRECT_URL?: string;
}

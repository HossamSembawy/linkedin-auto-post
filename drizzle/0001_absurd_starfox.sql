CREATE TABLE "linkedin_credentials" (
	"id" integer PRIMARY KEY NOT NULL,
	"encrypted_token" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);

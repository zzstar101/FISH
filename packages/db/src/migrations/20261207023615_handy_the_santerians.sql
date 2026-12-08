-- 同 20260928211315（vector 扩展引导）的例外：drizzle-kit 0.31 无法生成 CREATE EXTENSION，
-- 而 gin_trgm_ops 依赖 pg_trgm（PostgreSQL trusted 扩展，普通库所有者可执行），必须前置引导。
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "listing_visual_embeddings_embedding_hnsw_idx" ON "listing_visual_embeddings" USING hnsw ("embedding" vector_cosine_ops) WITH (m=16,ef_construction=64);--> statement-breakpoint
CREATE INDEX "recommendation_events_detail_view_listing_occurred_idx" ON "recommendation_events" USING btree ("listing_id","occurred_at","user_id","anonymous_session_id") WHERE "recommendation_events"."event_type" = 'DETAIL_VIEW';--> statement-breakpoint
CREATE INDEX "recommendation_events_impression_listing_occurred_idx" ON "recommendation_events" USING btree ("listing_id","occurred_at","user_id","anonymous_session_id") WHERE "recommendation_events"."event_type" = 'IMPRESSION';--> statement-breakpoint
CREATE INDEX "embeddings_listing_embedding_hnsw_idx" ON "embeddings" USING hnsw ("embedding" vector_cosine_ops) WITH (m=16,ef_construction=64) WHERE "embeddings"."listing_id" is not null;--> statement-breakpoint
CREATE INDEX "embeddings_wish_embedding_hnsw_idx" ON "embeddings" USING hnsw ("embedding" vector_cosine_ops) WITH (m=16,ef_construction=64) WHERE "embeddings"."wish_id" is not null;--> statement-breakpoint
CREATE INDEX "recommendation_request_items_request_id_listing_id_idx" ON "recommendation_request_items" USING btree ("request_id","listing_id");--> statement-breakpoint
CREATE INDEX "listings_active_sale_created_idx" ON "listings" USING btree ("created_at","id") WHERE "listings"."status" = 'ACTIVE' AND "listings"."moderation_status" = 'APPROVED' AND "listings"."listing_type" = 'SALE';--> statement-breakpoint
CREATE INDEX "listings_active_sale_category_created_idx" ON "listings" USING btree ("category","created_at","id") WHERE "listings"."status" = 'ACTIVE' AND "listings"."moderation_status" = 'APPROVED' AND "listings"."listing_type" = 'SALE';--> statement-breakpoint
CREATE INDEX "listings_title_trgm_gin_idx" ON "listings" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "listings_description_trgm_gin_idx" ON "listings" USING gin ("description" gin_trgm_ops);
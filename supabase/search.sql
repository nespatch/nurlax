-- Content search: transcripts, tags and embeddings (bge-m3, 1024 dims) on public.videos.
-- The embeddings are computed by the Cloudflare Worker in /worker; the browser never loads a model.
-- Run once in Supabase: Dashboard → SQL Editor → New query → paste → Run. Safe to run again.

create extension if not exists vector with schema extensions;

alter table public.videos add column if not exists tags text[] not null default '{}';
alter table public.videos add column if not exists transcript text;
alter table public.videos add column if not exists meta_emb extensions.vector(1024);       -- title + tags
alter table public.videos add column if not exists transcript_emb extensions.vector(1024); -- speech, null when the clip has none

create index if not exists videos_meta_emb_idx on public.videos
  using hnsw (meta_emb extensions.vector_cosine_ops);
create index if not exists videos_transcript_emb_idx on public.videos
  using hnsw (transcript_emb extensions.vector_cosine_ops);

-- Ranked search. A clip scores by whichever matches best: its title + tags, its speech,
-- or (score 1) a plain substring hit in the title or a tag, so exact words always surface.
-- security invoker: the caller's row-level security on videos still applies.
create or replace function public.match_videos(
  query_emb extensions.vector(1024),
  query_text text,
  min_score float default 0.45,
  max_rows int default 60
)
returns table (title text, path text, user_id uuid, tags text[], transcript text, score float)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  with term as (
    select nullif(lower(trim(regexp_replace(query_text, '[%_#]', '', 'g'))), '') as t
  ),
  scored as (
    select
      v.title, v.path, v.user_id, v.tags, v.transcript,
      greatest(
        coalesce(1 - (v.meta_emb <=> query_emb), 0),
        coalesce(1 - (v.transcript_emb <=> query_emb), 0),
        case when term.t is not null
               and (lower(v.title) like '%' || term.t || '%' or term.t = any (v.tags))
             then 1 else 0 end
      ) as score
    from public.videos v, term
  )
  select * from scored
  where score >= min_score
  order by score desc
  limit max_rows;
$$;

grant execute on function public.match_videos(extensions.vector, text, float, int) to authenticated;

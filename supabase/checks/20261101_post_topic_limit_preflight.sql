-- Read-only. Count ALL retained associations, including soft-deleted Topics.
-- Any returned row must be reviewed; never automatically unlink its Topics.
select post_id, count(*) as topic_count
from public.post_topics
group by post_id
having count(*) > 3
order by topic_count desc, post_id;

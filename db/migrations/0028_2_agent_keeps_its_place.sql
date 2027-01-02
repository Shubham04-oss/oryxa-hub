-- A person's agent goes on in a shared chat when eve ends the session it worked in (ORY-430; docs/schema.md,
-- `conversation`). Besides the main chat, only a chat that works for a shared one goes on in another session. A
-- check sees its own row alone, and which chats those are stands in another table.
alter table conversation drop constraint conversation_past_check;
create function conversation_past_check() returns trigger language plpgsql
  set search_path = public, pg_temp
  as $$ begin
    if not exists (select 1 from shared_chat_agent
                    where person_id = new.person_id and conversation_id = new.id) then
      raise exception 'this conversation has one session for life'
        using errcode = 'check_violation', constraint = 'conversation_past_check', table = 'conversation';
    end if;
    return new;
  end $$;
create trigger conversation_past_check before insert or update of main, past_sessions on conversation
  for each row when (not new.main and new.past_sessions <> '{}')
  execute function conversation_past_check();

import asyncio

from lectureai_engine.jobs.events import EventBus
from lectureai_engine.jobs.models import JobEvent


async def test_a_subscriber_receives_a_published_event_for_its_job_id():
    bus = EventBus()
    queue = await bus.subscribe("job-1")

    await bus.publish(JobEvent(job_id="job-1", event="queued", payload={}))

    received = await asyncio.wait_for(queue.get(), timeout=1)
    assert received.event == "queued"


async def test_a_subscriber_does_not_receive_events_for_a_different_job_id():
    bus = EventBus()
    queue = await bus.subscribe("job-1")

    await bus.publish(JobEvent(job_id="job-2", event="queued", payload={}))

    assert queue.empty()


async def test_multiple_subscribers_to_the_same_job_id_each_receive_the_event():
    bus = EventBus()
    first = await bus.subscribe("job-1")
    second = await bus.subscribe("job-1")

    await bus.publish(JobEvent(job_id="job-1", event="chapter_ready", payload={"index": 1}))

    assert (await asyncio.wait_for(first.get(), timeout=1)).payload == {"index": 1}
    assert (await asyncio.wait_for(second.get(), timeout=1)).payload == {"index": 1}


async def test_unsubscribe_stops_further_delivery():
    bus = EventBus()
    queue = await bus.subscribe("job-1")
    await bus.unsubscribe("job-1", queue)

    await bus.publish(JobEvent(job_id="job-1", event="queued", payload={}))

    assert queue.empty()


async def test_publishing_with_no_subscribers_does_not_raise():
    bus = EventBus()
    await bus.publish(JobEvent(job_id="job-nobody-is-listening", event="queued", payload={}))

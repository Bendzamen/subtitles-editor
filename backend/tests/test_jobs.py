import asyncio
import threading

import pytest

from app.jobs import JobManager, LimitReached, UserError


def manager(width=1, per_session=3, max_queue=50):
    return JobManager({"stt": width, "translate": 4}, per_session, max_queue, ttl=60)


async def finish(job):
    return [event async for item in job.stream() if item for _, event in [item]]


async def test_jobs_run_one_at_a_time_and_sessions_take_turns():
    jobs, order, running = manager(), [], 0

    def work(name):
        async def run(job):
            nonlocal running
            running += 1
            assert running == 1
            order.append(name)
            await asyncio.sleep(0.005)
            running -= 1

        return run

    # Anna queues three files before Boris queues one. Boris must not wait for all of Anna's.
    submitted = [jobs.submit("anna", "t", "stt", work(f"a{i}")) for i in range(3)]
    submitted.append(jobs.submit("boris", "t", "stt", work("b0")))
    await asyncio.gather(*(finish(j) for j in submitted))
    assert order == ["a0", "b0", "a1", "a2"]


async def test_queue_position_is_reported_and_updated():
    jobs, gate = manager(), asyncio.Event()

    async def wait(job):
        await gate.wait()

    async def quick(job):
        pass

    jobs.submit("a", "t", "stt", wait)
    second, third = jobs.submit("b", "t", "stt", quick), jobs.submit("c", "t", "stt", quick)
    assert [e["position"] for e in third.events] == [2]
    jobs.cancel(second)
    assert [e["position"] for e in third.events] == [2, 1]
    gate.set()
    assert (await finish(third))[-1]["type"] == "done"
    assert second.state == "cancelled"


async def test_events_from_a_worker_thread_arrive_in_order_before_done():
    jobs = manager()

    async def run(job):
        await asyncio.to_thread(lambda: [job.emit("cues", n=i) for i in range(200)])

    events = await finish(jobs.submit("a", "t", "stt", run))
    assert [e["n"] for e in events if e["type"] == "cues"] == list(range(200))
    assert events[-1]["type"] == "done"


async def test_stream_resumes_after_a_given_event():
    jobs = manager()

    async def run(job):
        for i in range(5):
            job.emit("cues", n=i)

    job = jobs.submit("a", "t", "stt", run)
    await finish(job)
    resumed = [item async for item in job.stream(3) if item]
    assert [(i, e.get("n")) for i, e in resumed][:2] == [(4, 3), (5, 4)]


async def test_cancel_stops_a_running_thread_between_steps():
    jobs, started, steps = manager(), threading.Event(), []

    def work(job):
        for i in range(1000):
            job.check_cancelled()
            steps.append(i)
            started.set()
            job.cancelled.wait(0.01)

    async def run(job):
        await asyncio.to_thread(work, job)

    job = jobs.submit("a", "t", "stt", run)
    await asyncio.to_thread(started.wait)
    jobs.cancel(job)
    assert (await finish(job))[-1]["type"] == "cancelled"
    assert len(steps) < 5


async def test_errors_show_expected_messages_and_hide_internal_ones(tmp_path):
    jobs = manager()

    async def expected(job):
        raise UserError("No speech was found.")

    async def bug(job):
        raise RuntimeError("secret /path/on/server")

    folder = tmp_path / "job-1"
    folder.mkdir()
    first = await finish(jobs.submit("a", "t", "stt", expected, folder))
    second = await finish(jobs.submit("a", "t", "stt", bug))
    assert first[-1] == {"type": "error", "message": "No speech was found."}
    assert "secret" not in second[-1]["message"]
    assert not folder.exists()  # audio is removed whatever happens


async def test_limits_per_session_and_overall():
    async def wait(job):
        await asyncio.sleep(10)

    jobs = manager(per_session=2, max_queue=3)
    jobs.submit("a", "t", "stt", wait)
    jobs.submit("a", "t", "stt", wait)
    with pytest.raises(LimitReached, match="maximum"):
        jobs.submit("a", "t", "stt", wait)
    jobs.submit("b", "t", "stt", wait)
    with pytest.raises(LimitReached, match="busy"):
        jobs.submit("c", "t", "stt", wait)
    await jobs.shutdown()


async def test_other_sessions_cannot_see_a_job():
    jobs = manager()

    async def quick(job):
        pass

    job = jobs.submit("anna", "t", "stt", quick)
    assert jobs.get(job.id, "anna") is job
    assert jobs.get(job.id, "boris") is None
    await finish(job)

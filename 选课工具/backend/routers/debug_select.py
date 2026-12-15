"""Debug select router"""
import json, re, urllib.parse
from bs4 import BeautifulSoup
import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from config import settings
from proxy.session import client_manager

logger = __import__("logging").getLogger(__name__)
router = APIRouter()

@router.get("/debug/step-by-step")
async def debug_steps(request: Request):
    session_id = request.session.get("sid")
    if not session_id:
        import uuid
        session_id = str(uuid.uuid4())
        request.session["sid"] = session_id
    
    client = await client_manager.get_or_create(session_id)
    steps = []
    
    # Step 1: Fetch token
    try:
        resp = await client.get(f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index")
        soup = BeautifulSoup(resp.text, "html.parser")
        tv = soup.find(id="tokenValue")
        token = str(tv["value"]) if tv and tv.get("value") else ""
        st = {"step": "1_fetch_token", "status": resp.status_code, "len": len(resp.text), "has_token": bool(token), "url": str(resp.url)}
        if resp.status_code in (301, 302):
            st["redirect"] = resp.headers.get("location", "")
        steps.append(st)
    except Exception as e:
        steps.append({"step": "1_fetch_token", "error": str(e)})
        return JSONResponse({"steps": steps})
    
    # Step 2: Fetch fajhh  
    try:
        resp2 = await client.get(f"{settings.JW_BASE_URL}/student/courseSelect/freeCourse/index")
        soup2 = BeautifulSoup(resp2.text, "html.parser")
        f = soup2.find("input", {"name": "fajhh"})
        fajhh = str(f["value"]) if f and f.get("value") else ""
        st = {"step": "2_fetch_fajhh", "status": resp2.status_code, "len": len(resp2.text), "fajhh": fajhh, "url": str(resp2.url)}
        if resp2.status_code in (301, 302):
            st["redirect"] = resp2.headers.get("location", "")
        steps.append(st)
    except Exception as e:
        steps.append({"step": "2_fetch_fajhh", "error": str(e)})
        return JSONResponse({"steps": steps})
    
    # Step 3: checkInputCodeAndSubmit
    fd = {"dealType": "5", "kcIds": "304065010_01", "kcms": "", "fajhh": fajhh, "fj": "", "sj": "0_0"}
    ps = urllib.parse.urlencode(fd)
    cd = f"{ps}&inputCode=&tokenValue={token}"
    
    try:
        ck = await client.post(
            f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/checkInputCodeAndSubmit",
            content=cd,
            headers={"Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest",
                     "Accept": "application/json, text/javascript, */*; q=0.01",
                     "Referer": f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index"}
        )
        try:
            result = ck.json()
        except:
            result = {"raw": ck.text[:200], "status": ck.status_code}
        steps.append({"step": "3_check", "status": ck.status_code, "result": result})
    except Exception as e:
        steps.append({"step": "3_check", "error": str(e)})
        return JSONResponse({"steps": steps})
    
    # Step 4: waitingfor
    r = result.get("result", "") if isinstance(result, dict) else ""
    if r == "ok":
        try:
            wf = await client.post(
                f"{settings.JW_BASE_URL}/student/courseSelect/selectCourses/waitingfor",
                data=fd,
                headers={"Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest",
                         "Accept": "application/json, text/javascript, */*; q=0.01",
                         "Referer": f"{settings.JW_BASE_URL}/student/courseSelect/selectCourse/index"}
            )
            ct = wf.headers.get("content-type", "")
            info = {"status": wf.status_code, "type": ct}
            if "json" in ct:
                try: info["json"] = wf.json()
                except: info["text"] = wf.text[:300]
            else:
                s = BeautifulSoup(wf.text, "html.parser")
                for sc in s.find_all("script"):
                    if sc.string:
                        m = re.search(r'redisKey\s*=\s*"([^"]+)"', sc.string)
                        if m:
                            info["redisKey"] = m.group(1)
                            break
                if "redisKey" not in info:
                    info["body_preview"] = s.get_text(separator="\n", strip=True)[:200]
            steps.append({"step": "4_waitingfor", "info": info})
        except Exception as e:
            steps.append({"step": "4_waitingfor", "error": str(e)})
    else:
        steps.append({"step": "4_waitingfor", "skipped": True})
    
    return JSONResponse({"steps": steps})

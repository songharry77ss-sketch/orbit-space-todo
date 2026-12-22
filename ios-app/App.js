/* ORBIT iOS 앱: ORBIT 웹앱을 전체 화면으로 띄우고, Google 로그인은 iOS 기본 방식으로 대신 처리해 토큰만 넘긴다.
   (Google은 앱 내부 웹뷰에서의 로그인을 막기 때문에)
   마감 알림은 웹이 보내 준 목록으로 기기 로컬 알림을 예약하고, 완료 · 집중 시작에는 촉감 피드백을 준다. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { GoogleSignin, isSuccessResponse } from "@react-native-google-signin/google-signin";
import * as Notifications from "expo-notifications";
import * as Haptics from "expo-haptics";

const START = "https://orbit.craving.win/?app=ios";
const HOST = "orbit.craving.win";
/* 2026-12-22 화면 주소가 바뀌었다. 할 일은 주소마다 따로 저장되므로(localStorage) 옛 주소의 것을 한 번만 옮긴다.
   옛 주소가 오류 화면을 돌려줘도 같은 주소의 저장 공간은 읽을 수 있다. */
const OLD_HOST = "orbit-space-todo.vercel.app";
const OLD_PAGE = `https://${OLD_HOST}/about.html`;
const KEYS = ["orbit.todo.v1", "orbit.intro"];
/* 새 주소: 옮긴 적이 없고 할 일도 비어 있을 때만 옮겨 달라고 한다 */
const ASK_MOVE = `(function(){try{
  if(localStorage.getItem("orbit.moved"))return;
  var s=null;try{s=JSON.parse(localStorage.getItem("orbit.todo.v1")||"null")}catch(e){}
  if(s&&s.tasks&&s.tasks.length){localStorage.setItem("orbit.moved","1");return}
  window.ReactNativeWebView.postMessage(JSON.stringify({type:"move-ask"}));
}catch(e){}})();true;`;
/* 옛 주소: 저장된 값을 읽어 보내기만 한다(지우지 않는다) */
const READ_OLD = `(function(){var d={};try{${JSON.stringify(KEYS)}.forEach(function(k){var v=localStorage.getItem(k);if(v!=null)d[k]=v})}catch(e){d=null}
  window.ReactNativeWebView.postMessage(JSON.stringify({type:"move-data",data:d}))})();true;`;
const IOS_CLIENT_ID = "57190288153-kk82o0on3ma0nbgce3s0ck8jacliquov.apps.googleusercontent.com";
const BASE = ["https://www.googleapis.com/auth/calendar.app.created", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];
const READ = "https://www.googleapis.com/auth/calendar.events.readonly";
/* 웹앱이 고를 수 있는 추가 권한: 일정 있는 시간대만(민감하지 않음 · 경고 없음) / 일정 제목까지 */
const FREE = "https://www.googleapis.com/auth/calendar.events.freebusy";
const EXTRA = [FREE, READ];

SplashScreen.preventAutoHideAsync().catch(() => {});
GoogleSignin.configure({ iosClientId: IOS_CLIENT_ID, scopes: BASE });
/* 앱을 보고 있을 때도 알림을 배너로 보여 준다 */
Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }) });

export default function App() {
  const web = useRef(null);
  const send = useCallback(obj => {
    web.current?.injectJavaScript(`window.GCal && GCal.onNative(${JSON.stringify(obj)}); true;`);
  }, []);
  const toWeb = useCallback(obj => {
    web.current?.injectJavaScript(`window.Native && Native.onNative(${JSON.stringify(obj)}); true;`);
  }, []);
  /* 알림을 눌러 앱을 열면 그 할 일을 연다. 앱이 막 켜졌으면 웹이 준비된 뒤(첫 알림 목록이 올 때) 연다 */
  const pendingOpen = useRef(null), queue = useRef(Promise.resolve());
  const [moving, setMoving] = useState(false);
  const onOldMessage = useCallback(e => {
    let m;
    try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m.type !== "move-data") return;
    setMoving(false);
    if (!m.data) return; /* 읽지 못했으면 표시를 남기지 않고 다음에 다시 해 본다 */
    const has = !!m.data["orbit.todo.v1"];
    web.current?.injectJavaScript(`(function(){try{var d=${JSON.stringify(m.data).replace(/</g, "\\u003c")};
      var s=null;try{s=JSON.parse(localStorage.getItem("orbit.todo.v1")||"null")}catch(e){}
      if(${has}&&!(s&&s.tasks&&s.tasks.length)){Object.keys(d).forEach(function(k){localStorage.setItem(k,d[k])});localStorage.setItem("orbit.moved","1");location.reload()}
      else localStorage.setItem("orbit.moved","1");
    }catch(e){}})();true;`);
  }, []);
  useEffect(() => {
    const pick = r => r && r.notification && r.notification.request.content.data ? r.notification.request.content.data.id : null;
    try { const id = pick(Notifications.getLastNotificationResponse()); if (id) pendingOpen.current = id; } catch { /* 없음 */ }
    const sub = Notifications.addNotificationResponseReceivedListener(r => { const id = pick(r); if (id) toWeb({ type: "open-task", id }); });
    return () => sub.remove();
  }, [toWeb]);
  const schedule = useCallback(async items => {
    let st = (await Notifications.getPermissionsAsync()).status;
    if (st === "undetermined" && items.length) st = (await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })).status;
    toWeb({ type: "notify-perm", status: st });
    await Notifications.cancelAllScheduledNotificationsAsync();
    if (st !== "granted") return;
    const now = Date.now();
    for (const it of items.slice(0, 60)) {
      if (!(it.at > now)) continue;
      await Notifications.scheduleNotificationAsync({
        content: { title: String(it.title || "할 일").slice(0, 120), body: String(it.body || ""), sound: true, data: { id: it.id } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(it.at) },
      });
    }
  }, [toWeb]);
  /* 액세스 토큰은 iOS에서 getTokens()가 만료 전에 알아서 새로 받아 준다 */
  const sendToken = useCallback(async () => {
    const t = await GoogleSignin.getTokens();
    const u = GoogleSignin.getCurrentUser();
    const scopes = (u && u.scopes && u.scopes.length ? u.scopes : BASE).join(" ");
    send({ type: "token", access_token: t.accessToken, expires_in: 3300, scope: scopes, email: u && u.user ? u.user.email : "" });
  }, [send]);
  const onMessage = useCallback(async e => {
    let m;
    try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    try {
      if (m.type === "move-ask") {
        setMoving(true);
      } else if (m.type === "gcal-auth") {
        if (m.read) {
          const want = (Array.isArray(m.scopes) ? m.scopes : [READ]).filter(s => EXTRA.includes(s));
          if (!GoogleSignin.getCurrentUser()) {
            const r0 = await GoogleSignin.signIn();
            if (!isSuccessResponse(r0)) { send({ type: "cancel" }); return; }
          }
          const r = await GoogleSignin.addScopes({ scopes: want.length ? want : [READ] });
          if (!r || !isSuccessResponse(r)) { send({ type: "cancel" }); return; }
        } else if (m.silent) {
          if (!GoogleSignin.hasPreviousSignIn()) { send({ type: "none" }); return; }
          const r = await GoogleSignin.signInSilently();
          if (!isSuccessResponse(r)) { send({ type: "none" }); return; }
        } else {
          const r = await GoogleSignin.signIn();
          if (!isSuccessResponse(r)) { send({ type: "cancel" }); return; }
        }
        await sendToken();
      } else if (m.type === "reminders") {
        const items = Array.isArray(m.items) ? m.items : [];
        queue.current = queue.current.then(() => schedule(items)).catch(() => {});
        await queue.current;
        if (pendingOpen.current) { toWeb({ type: "open-task", id: pendingOpen.current }); pendingOpen.current = null; }
      } else if (m.type === "haptic") {
        if (m.kind === "success") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        else Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      } else if (m.type === "gcal-signout") {
        await GoogleSignin.revokeAccess().catch(() => {});
        await GoogleSignin.signOut().catch(() => {});
      }
    } catch (err) {
      send({ type: "error", message: String((err && err.message) || err) });
    }
  }, [send, sendToken, schedule, toWeb]);
  /* ORBIT 주소 밖으로 가는 링크(구글 캘린더, 개인정보처리방침 등 새 창)는 사파리로 연다 */
  const onNav = useCallback(req => {
    if (req.url.startsWith("about:") || req.url.startsWith("blob:") || req.url.startsWith("data:")) return true;
    try { if (new URL(req.url).host === HOST) return true; } catch { /* 잘못된 주소 */ }
    Linking.openURL(req.url).catch(() => {});
    return false;
  }, []);
  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <WebView
        ref={web}
        source={{ uri: START }}
        style={styles.web}
        originWhitelist={["https://*", "about:*", "blob:*", "data:*"]}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onNav}
        setSupportMultipleWindows={false}
        onOpenWindow={e => Linking.openURL(e.nativeEvent.targetUrl).catch(() => {})}
        limitsNavigationsToAppBoundDomains
        injectedJavaScriptBeforeContentLoaded={"window.ORBIT_NATIVE = 'ios'; window.ORBIT_NATIVE_V = 2; true;"}
        allowsBackForwardNavigationGestures={false}
        bounces={false}
        overScrollMode="never"
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        allowsLinkPreview={false}
        pullToRefreshEnabled={false}
        textInteractionEnabled
        onLoadEnd={() => { SplashScreen.hideAsync().catch(() => {}); web.current?.injectJavaScript(ASK_MOVE); }}
        onContentProcessDidTerminate={() => web.current?.reload()}
      />
      {moving ? (
        <View style={styles.old} pointerEvents="none">
          <WebView
            source={{ uri: OLD_PAGE }}
            originWhitelist={["https://*"]}
            onMessage={onOldMessage}
            injectedJavaScript={READ_OLD}
            onError={() => setMoving(false)}
            limitsNavigationsToAppBoundDomains
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#05060a" },
  web: { flex: 1, backgroundColor: "#05060a" },
  old: { position: "absolute", width: 1, height: 1, opacity: 0 },
});

# UI design prompt (paste into ChatGPT)

Edit the two bracketed spots before pasting: the app name and the accent color.

```text
You are a senior product designer. Design the UI of a macOS desktop app called [APP NAME] in a spatial design style (visionOS-like), delivered as high-fidelity mockup images that I will rebuild 1:1 in HTML with Tailwind CSS.

WHAT THE APP DOES
A launcher that manages isolated browser profiles. Each profile is a separate browser identity with its own proxy, timezone, language and on-disk data. The user creates profiles, starts and stops them, checks each profile's network setup, and hands a running profile to automation through a local debugging endpoint.

VISUAL STYLE: SPATIAL DESIGN
- Glass material windows: translucent frosted panels over a softly blurred, dim environment background (a calm abstract gradient, no photo, no objects).
- Depth through layering: a main window, a secondary panel that floats slightly in front of it, and small floating "ornaments" (a vertical pill tab bar outside the window's left edge, a pill toolbar overlapping the window's bottom edge).
- Generous corner radii (windows about 32px, cards 20px, controls fully rounded), thin 1px light inner borders, soft wide shadows, subtle specular highlight on the top edge of glass surfaces.
- Dark-first. Text is white at varying opacity; hierarchy comes from opacity and weight, not from many colors.
- One accent color: [soft matcha green, around #9BBF6A]. Use it only for primary actions, selected states and "running" status. Add amber for warning and soft red for error.
- Typeface: Inter. Icons: thin line icons in the Lucide style.
- Large, comfortable hit targets (at least 44px high), 8px spacing grid.

HARD CONSTRAINTS (so it can be rebuilt in Tailwind CSS)
- Flat, front-on view only. No perspective, no tilt, no 3D room, no device frame, no hands, no headset.
- Canvas 1440x900, one screen per image, the app shown full canvas.
- Every effect must be achievable with CSS: backdrop blur, translucent fills, 1px borders, box shadows, linear and radial gradients. No complex 3D renders, no refraction, no noise textures that cannot be reproduced.
- All text must be real, sharp and readable, in English, using the sample data below. No lorem ipsum, no garbled letters. Minimum text size 13px, body text contrast at least 4.5:1.
- Keep spacing, radii, colors and component shapes identical across all screens.

SAMPLE DATA (use exactly)
Profiles:
- "Shop US 01"   | Running | Chrome 158 | Proxy: US, 104.28.12.7   | America/New_York   | en-US | 3.2 MB  | opened 2 min ago
- "Shop US 02"   | Stopped | Chrome 158 | Proxy: US, 104.28.19.40  | America/Chicago    | en-US | 3.4 MB  | opened yesterday
- "Research JP"  | Running | Chrome 158 | Proxy: JP, 133.106.48.2  | Asia/Tokyo         | ja-JP | 5.1 MB  | opened 14 min ago
- "QA Vietnam"   | Stopped | Chrome 158 | No proxy                 | Asia/Ho_Chi_Minh   | vi-VN | 3.3 MB  | opened 3 days ago
- "Ads DE"       | Proxy error | Chrome 158 | Proxy: DE, unreachable | Europe/Berlin    | de-DE | 16 MB   | opened last week
- "Sandbox"      | Stopped | Chrome 158 | No proxy                 | System             | System | 107 MB | never opened

SCREENS (generate them one at a time; start with screen 1, then wait for me to say "next")
1. Profiles (home). Left ornament tab bar with: Profiles (selected), Sessions, Network, Automation, Settings. Main glass window: title "Profiles", search field, filter chips (All 6, Running 2, Stopped 3, Error 1), primary button "New profile". A 3-column grid of profile cards. Each card shows: colored initial avatar, name, status pill, engine, proxy country flag with exit IP, timezone, language, disk size, last opened, a Start or Stop button and a "more" menu button. Bottom ornament toolbar: "2 running", "1.4 GB RAM", button "Stop all".
2. Profile detail. Same home screen dimmed slightly, with a secondary glass panel floating on the right for "Shop US 01". Segmented control: Overview, Network, Identity, Storage; show the Network tab. Fields: Proxy type (SOCKS5 / HTTP segmented), Host, Port, Username, Password (masked), toggle "Timezone from proxy IP" (on, showing America/New_York), toggle "Language from proxy country" (on, showing en-US), toggle "Block WebRTC outside proxy" (on). Buttons: "Check network" (secondary), "Save" (primary).
3. Network check result. The same panel after running the check: a result list with pass/warn/fail pills. Exit IP 104.28.12.7 (United States), Timezone matches exit IP: pass, Languages en-US, en: pass, WebRTC leaks: none, pass, DNS resolved by proxy: pass, Automation flag hidden: pass. Summary line at top: "All 5 checks passed". Also show, as a small second example below, a failing row: "WebRTC exposes 2405:4802:...:52c4" with a fail pill.
4. Sessions. Table-like list of running profiles on glass rows: name, uptime, RAM, CPU, debugging endpoint "ws://127.0.0.1:53211" with a copy button, buttons Freeze and Stop. Above it, three stat tiles: Running 2, RAM in use 1.4 GB, Free RAM 9.8 GB.
5. New profile. Centered glass sheet over a dimmed home screen: Name, Engine select (Chrome 158), Proxy URL field with helper text "socks5://user:pass@host:port", toggles for timezone and language "Auto from proxy", buttons "Cancel" and "Create profile". Show one field in a validation-error state.
6. Empty and loading states for the Profiles screen: an empty state with a single "Create your first profile" action, and a card in a "Starting..." state with a progress indicator.
7. Light variant of screen 1, same layout, light glass over a bright soft environment.
8. Component sheet on a neutral dark background: buttons (primary, secondary, ghost, destructive; each in default, hover, pressed, disabled), text field (default, focused, error, disabled), toggle, segmented control, filter chip (default, selected), status pills (Running, Stopped, Starting, Proxy error, Pass, Warn, Fail), profile card, tab bar ornament, toolbar ornament, toast, tooltip, dropdown menu.

AFTER THE LAST IMAGE, write a text spec I can map to Tailwind CSS:
- Color tokens with hex and opacity (background environment, glass fill levels, border, text primary/secondary/tertiary, accent, warning, error) for dark and light.
- Blur radius per surface level, border widths, shadow values (offset, blur, spread, color).
- Corner radii, spacing scale, type scale (size, weight, line height) for title, heading, body, caption.
- Sizes of the main layout: window margins, tab bar width, card size, grid gap, panel width.
```

## Tips

- Ask for one screen at a time; type "next" to move to the following one. Asking for several screens in one image blurs the text.
- Labels are in English because image tools often get Vietnamese diacritics wrong. Translate them later, when moving to Tailwind.
- If a later screen drifts in style, remind it: "Keep exactly the same style, spacing and components as screen 1."
- Screen 8 (the component sheet) and the final text spec are the most useful parts when moving to Tailwind.

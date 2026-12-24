local parts = {}

local SELF_DIR = nil
do
	if debug and debug.getinfo then
		local ok_i, info = pcall(debug.getinfo, 1, "S")
		if ok_i and info and type(info.source) == "string" and string.sub(info.source, 1, 1) == "@" then
			local src = string.sub(info.source, 2)
			local d = string.match(src, "^(.*)[/\\][^/\\]+$")
			if d and d ~= "" then SELF_DIR = d end
		end
	end
end

local IS_LUAJ = (type(_VERSION) == "string" and string.find(_VERSION, "Luaj", 1, true) ~= nil) or (luajava ~= nil)

local OP_RADAR_ANIM_OFF  = get_property_op()
local OP_RADAR_ANIM_ON   = get_property_op()
local OP_RADAR_LITE_OFF  = get_property_op()
local OP_RADAR_LITE_ON   = get_property_op()
local OP_RADAR_LITE_WIRE = get_property_op()
local OP_EST_KEIZ        = get_property_op()
local OP_EST_KOMASAN     = get_property_op()
local OP_EST_WALKURE     = get_property_op()
local OP_EST_OFF         = get_property_op()
local TIMER_RADAR        = get_customTimer_id()

parts.property = {
	{name = "チャートアニメーション", item = {
		{name = "ON",  op = OP_RADAR_ANIM_ON},
		{name = "OFF", op = OP_RADAR_ANIM_OFF}
	}, def = "ON"},
	{name = "描画軽量化 (beatoraja推奨)", item = {
		{name = "OFF",             op = OP_RADAR_LITE_OFF},
		{name = "ON (軽量)",        op = OP_RADAR_LITE_ON},
		{name = "超軽量 (枠線のみ)", op = OP_RADAR_LITE_WIRE}
	}, def = IS_LUAJ and "ON (軽量)" or "OFF"},
	{name = "推定難易度ソース", item = {
		{name = "walkure (est_walkure)",          op = OP_EST_WALKURE},
		{name = "komasan (est_komasan)",          op = OP_EST_KOMASAN},
		{name = "keiz_BMS Difficulty (est_keiz)", op = OP_EST_KEIZ},
		{name = "非表示",                          op = OP_EST_OFF}
	}, def = "walkure (est_walkure)"},
}

local function load_chart(parts_position, use_bar)
	parts_position = parts_position or {x = 663, y = 241}
	local use_anim = (skin_config and skin_config.option and skin_config.option["チャートアニメーション"]) ~= OP_RADAR_ANIM_OFF
	local lite_opt = skin_config and skin_config.option and skin_config.option["描画軽量化 (beatoraja推奨)"]
	local is_luaj = IS_LUAJ
	local use_wire = (lite_opt == OP_RADAR_LITE_WIRE)
	local use_lite = (lite_opt == OP_RADAR_LITE_ON) or use_wire or (is_luaj and lite_opt == nil)
	do

		local RADAR_MAX = 500
		local RADAR_AXES = {
			{key = "notes",   r = 80,  g = 195, b = 255},
			{key = "peak",    r = 255, g = 95,  b = 105},
			{key = "chord",   r = 255, g = 175, b = 65},
			{key = "ln",      r = 80,  g = 220, b = 140},
			{key = "scratch", r = 245, g = 105, b = 195},
			{key = "gimmick", r = 175, g = 125, b = 255},
			{key = "jack",    r = 245, g = 225, b = 80},
			{key = "delay",   r = 70,  g = 225, b = 220},
			{key = "axis",    r = 165, g = 240, b = 75},
			{key = "gachi",   r = 255, g = 132, b = 72},
		}

		local function clamp_score(v)
			local n = tonumber(v)
			if not n then return 0 end
			n = math.floor(n + 0.5)
			if n < 0 then return 0 end
			if n > RADAR_MAX then return RADAR_MAX end
			return n
		end

		local function trim_cr(line)
			local len = #line
			if len > 0 and string.byte(line, len) == 13 then
				return string.sub(line, 1, len - 1)
			end
			return line
		end

		local function trim_ws(s)
			if type(s) ~= "string" then return "" end
			local i = 1
			local j = #s
			while i <= j and string.byte(s, i) <= 32 do i = i + 1 end
			while j >= i and string.byte(s, j) <= 32 do j = j - 1 end
			if i > j then return "" end
			return string.sub(s, i, j)
		end

		-- Pattern-free RFC4180 CSV parser (byte scanning only; stops once max_cols are collected)
		local function parse_csv_line_nopattern(line, max_cols)
			local fields = {}
			local fcount = 0
			local len = #line
			local i = 1
			while i <= len do
				local b = string.byte(line, i)
				if b == 34 then -- '"'
					i = i + 1
					local seg_start = i
					local parts_buf = nil
					while i <= len do
						if string.byte(line, i) == 34 then
							if i + 1 <= len and string.byte(line, i + 1) == 34 then
								if not parts_buf then parts_buf = {} end
								if i > seg_start then
									parts_buf[#parts_buf + 1] = string.sub(line, seg_start, i - 1)
								end
								parts_buf[#parts_buf + 1] = '"'
								i = i + 2
								seg_start = i
							else
								break
							end
						else
							i = i + 1
						end
					end
					local val
					if parts_buf then
						if i > seg_start then
							parts_buf[#parts_buf + 1] = string.sub(line, seg_start, i - 1)
						end
						val = table.concat(parts_buf)
					else
						val = string.sub(line, seg_start, i - 1)
					end
					fcount = fcount + 1
					fields[fcount] = val
					if max_cols and fcount >= max_cols then break end
					if i <= len and string.byte(line, i) == 34 then
						i = i + 1
					end
					if i <= len and string.byte(line, i) == 44 then -- ','
						i = i + 1
						if i > len then
							fcount = fcount + 1
							fields[fcount] = ""
						end
					end
				else
					local start_pos = i
					while i <= len and string.byte(line, i) ~= 44 do
						i = i + 1
					end
					fcount = fcount + 1
					fields[fcount] = string.sub(line, start_pos, i - 1)
					if max_cols and fcount >= max_cols then break end
					if i <= len and string.byte(line, i) == 44 then
						i = i + 1
						if i > len then
							fcount = fcount + 1
							fields[fcount] = ""
						end
					else
						break
					end
				end
			end
			return fields
		end

		local function add_candidate(list, seen, p)
			if type(p) ~= "string" or p == "" then return end
			if not seen[p] then
				seen[p] = true
				table.insert(list, p)
			end
			-- Also derive relative paths from absolute paths so Japanese parent folders are bypassed
			local norm = string.gsub(p, "\\", "/")
			local rel1 = string.match(norm, "/(skins?/[^/]+/.*)$")
			if rel1 and not seen[rel1] then
				seen[rel1] = true
				table.insert(list, rel1)
			end
			local rel2 = string.match(norm, "/(customize/advanced/.*)$")
			if rel2 and not seen[rel2] then
				seen[rel2] = true
				table.insert(list, rel2)
			end
		end

		local function collect_candidates(filename)
			local list = {}
			local seen = {}
			local rel_data = "customize/advanced/bms-radar/data/" .. filename
			if SELF_DIR and SELF_DIR ~= "" then
				add_candidate(list, seen, SELF_DIR .. "/data/" .. filename)
			end
			if skin_config and skin_config.get_path then
				local pd = skin_config.get_path(rel_data)
				if pd and pd ~= "" then add_candidate(list, seen, pd) end
				local pr = skin_config.get_path(filename)
				if pr and pr ~= "" then add_candidate(list, seen, pr) end
			end
			if ADVANCED_PATH and ADVANCED_PATH ~= "" then
				add_candidate(list, seen, ADVANCED_PATH .. "/bms-radar/data/" .. filename)
			end
			add_candidate(list, seen, "skin/m_select/" .. rel_data)
			add_candidate(list, seen, "skin/m-select/" .. rel_data)
			add_candidate(list, seen, "skin/mz-select/" .. rel_data)
			add_candidate(list, seen, "skins/mz-select/" .. rel_data)
			add_candidate(list, seen, "skins/m_select/" .. rel_data)
			add_candidate(list, seen, "skins/m-select/" .. rel_data)
			add_candidate(list, seen, rel_data)
			add_candidate(list, seen, "skin/m_select/" .. filename)
			add_candidate(list, seen, "skin/m-select/" .. filename)
			add_candidate(list, seen, "skin/mz-select/" .. filename)
			add_candidate(list, seen, filename)
			return list
		end

		local function read_text_luajava(p)
			if not luajava then return nil end
			local ok, text = pcall(function()
				local JFile = luajava.bindClass("java.io.File")
				local f = luajava.new(JFile, p)
				if not f or not f:exists() or not f:isFile() then return nil end
				local JFiles = luajava.bindClass("java.nio.file.Files")
				local JCharsets = luajava.bindClass("java.nio.charset.StandardCharsets")
				local JString = luajava.bindClass("java.lang.String")
				local bytes = JFiles:readAllBytes(f:toPath())
				return tostring(luajava.new(JString, bytes, JCharsets.UTF_8))
			end)
			if ok and type(text) == "string" then return text end
			return nil
		end

		local function safe_dofile(p)
			local last_err = nil
			local fh, ferr = io.open(p, "r")
			if fh then
				fh:close()
				local ok, res = pcall(dofile, p)
				if ok then return true, res, nil end
				last_err = "dofile:" .. tostring(res)
			else
				-- Even if io.open returns nil (e.g. sandbox size cap), try dofile directly once
				local ok_d, res_d = pcall(dofile, p)
				if ok_d and res_d ~= nil then
					return true, res_d, nil
				end
				last_err = "open:" .. tostring(ferr) .. "/dofile:" .. tostring(res_d)
			end
			if luajava then
				local src = read_text_luajava(p)
				if src then
					local loader = loadstring or load
					if loader then
						local chunk, cerr = loader(src, "@" .. p)
						if chunk then
							local ok, res = pcall(chunk)
							if ok then return true, res, nil end
							last_err = "luaj:" .. tostring(res)
						else
							last_err = "luaj_load:" .. tostring(cerr)
						end
					end
				end
			end
			return false, nil, last_err
		end

		local function open_line_iter(p)
			local fh = io.open(p, "r")
			if fh then
				return function()
					local line = fh:read("*l")
					if line == nil then fh:close() end
					return line
				end
			end
			if luajava then
				local src = read_text_luajava(p)
				if src then
					local pos = 1
					local len = #src
					return function()
						if pos > len then return nil end
						local nl = string.find(src, "\n", pos, true)
						if nl then
							local line = string.sub(src, pos, nl - 1)
							pos = nl + 1
							return line
						else
							local line = string.sub(src, pos)
							pos = len + 1
							return line
						end
					end
				end
			end
			return nil
		end

		local est_opt = skin_config.option["推定難易度ソース"]
		local est_hide = (est_opt == OP_EST_OFF)
		local est_src_key = "walkure"
		if est_opt == OP_EST_KEIZ then
			est_src_key = "keiz"
		elseif est_opt == OP_EST_KOMASAN then
			est_src_key = "komasan"
		elseif est_opt == OP_EST_WALKURE then
			est_src_key = "walkure"
		end

		local lua_files = {"radar.lua", "radar_" .. est_src_key .. ".lua", "radar_walkure.lua", "radar_komasan.lua", "radar_keiz.lua"}
		local csv_files = {"radar.csv", "radar_" .. est_src_key .. ".csv", "radar_walkure.csv", "radar_komasan.csv", "radar_keiz.csv"}

		local function load_lua_db_at(p)
			if is_luaj and _G then _G.BMS_RADAR_SLIM_DB = true end
			local ok, db, derr = safe_dofile(p)
			if is_luaj and _G then _G.BMS_RADAR_SLIM_DB = nil end
			if not ok or type(db) ~= "table" then
				return nil, derr, 0
			end
			if db.sharded == true and type(db.parts) == "table" then
				local dir = string.match(p, "^(.*[/\\])[^/\\]+$") or ""
				local merged = {
					by_sha256 = (not is_luaj) and {} or nil,
					by_md5 = (not is_luaj) and {} or nil,
					by_title_notes = {},
					by_title = {},
				}
				local loaded_parts = 0
				local last_part_err = nil
				for _, part_name in ipairs(db.parts) do
					local part_ok = false
					local part_cands = {}
					if dir ~= "" then table.insert(part_cands, dir .. part_name) end
					for _, cp in ipairs(collect_candidates(part_name)) do
						table.insert(part_cands, cp)
					end
					for _, pp in ipairs(part_cands) do
						if _G then
							_G.BMS_RADAR_TARGET_DB = merged
							if is_luaj then _G.BMS_RADAR_SLIM_DB = true end
						end
						local pok, pres, perr = safe_dofile(pp)
						if _G then
							_G.BMS_RADAR_TARGET_DB = nil
							if is_luaj then _G.BMS_RADAR_SLIM_DB = nil end
						end
						if pok and type(pres) == "table" then
							part_ok = true
							loaded_parts = loaded_parts + 1
							break
						end
						if perr then last_part_err = pp .. " => " .. perr end
					end
					if not part_ok and last_part_err then
						derr = last_part_err
					end
					if is_luaj and collectgarbage then collectgarbage("step") end
				end
				if loaded_parts > 0 then
					if is_luaj then
						merged.by_sha256 = nil
						merged.by_md5 = nil
						if collectgarbage then collectgarbage("collect") end
					end
					return merged, nil, loaded_parts
				end
				return nil, derr or last_part_err, 0
			end
			if type(db.by_md5) == "table" or type(db.by_title) == "table" then
				if is_luaj then
					db.by_sha256 = nil
					db.by_md5 = nil
					if collectgarbage then collectgarbage("collect") end
				end
				return db, nil, 1
			end
			return nil, derr, 0
		end

		local radar_db = nil
		local loaded_file = nil
		local loaded_path = nil
		local loaded_parts_cnt = 0
		local last_load_err = nil
		local first_open_err = nil

		-- Priority 1: Load pre-generated Lua DB (supports both single and sharded manifest)
		for _, fname in ipairs(lua_files) do
			for _, p in ipairs(collect_candidates(fname)) do
				local db, derr, pcnt = load_lua_db_at(p)
				if derr then
					if not first_open_err then first_open_err = p .. " => " .. derr end
					if string.sub(derr, 1, 7) == "dofile:" or string.sub(derr, 1, 5) == "luaj:" then
						last_load_err = p .. " => " .. derr
					end
				end
				if db then
					radar_db = db
					loaded_file = fname
					loaded_path = p
					loaded_parts_cnt = pcnt
					break
				end
			end
			if radar_db then break end
		end

		-- Priority 2: Fallback to radar CSV without any Lua pattern functions
		if not radar_db then
			radar_db = {
				by_sha256 = {},
				by_md5 = {},
				by_title_notes = {},
				by_title = {},
			}
			local line_iter = nil
			for _, fname in ipairs(csv_files) do
				for _, p in ipairs(collect_candidates(fname)) do
					line_iter = open_line_iter(p)
					if line_iter then
						loaded_file = fname
						loaded_path = p
						break
					end
				end
				if line_iter then break end
			end

			if line_iter then
				local col = nil
				local max_needed_col = 0
				local line_no = 0
				for raw_line in line_iter do
					line_no = line_no + 1
					local line = trim_cr(raw_line)
					if line_no == 1 then
						if #line >= 3 and string.byte(line, 1) == 239 and string.byte(line, 2) == 187 and string.byte(line, 3) == 191 then
							line = string.sub(line, 4)
						end
						local hdr = parse_csv_line_nopattern(line, nil)
						col = {}
						for idx, name in ipairs(hdr) do
							col[name] = idx
						end
						local needed = {"sha256", "md5", "title", "notes_count", "bmsir_est_level", "bmsir_confidence", "est_easy", "est_easy_conf", "est_hard", "est_hard_conf"}
						for _, k in ipairs(needed) do
							if col[k] and col[k] > max_needed_col then max_needed_col = col[k] end
						end
						for _, ax in ipairs(RADAR_AXES) do
							if col[ax.key] and col[ax.key] > max_needed_col then max_needed_col = col[ax.key] end
						end
						if max_needed_col == 0 then max_needed_col = nil end
					elseif line ~= "" and col then
						local row = parse_csv_line_nopattern(line, max_needed_col)
						local entry = {}
						for idx_ax, ax in ipairs(RADAR_AXES) do
							local idx = col[ax.key]
							entry[idx_ax] = idx and clamp_score(row[idx]) or 0
						end
						local est_idx = col["bmsir_est_level"]
						local est_e_idx = col["est_easy"]
						local est_h_idx = col["est_hard"]
						local est_val = est_idx and trim_ws(row[est_idx] or "") or ""
						local est_e_val = est_e_idx and trim_ws(row[est_e_idx] or "") or ""
						local est_h_val = est_h_idx and trim_ws(row[est_h_idx] or "") or ""
						if est_val ~= "" or est_e_val ~= "" or est_h_val ~= "" then
							entry[11] = est_val
							entry[12] = col["bmsir_confidence"] and trim_ws(row[col["bmsir_confidence"]] or "") or ""
							if est_e_val ~= "" or est_h_val ~= "" then
								entry[13] = est_e_val
								entry[14] = col["est_easy_conf"] and trim_ws(row[col["est_easy_conf"]] or "") or ""
								entry[15] = est_h_val
								entry[16] = col["est_hard_conf"] and trim_ws(row[col["est_hard_conf"]] or "") or ""
							end
						end
						if not is_luaj then
							local sha = col["sha256"] and string.lower(row[col["sha256"]] or "") or ""
							local md5 = col["md5"] and string.lower(row[col["md5"]] or "") or ""
							if sha ~= "" then
								radar_db.by_sha256[sha] = entry
							end
							if md5 ~= "" then
								radar_db.by_md5[md5] = entry
							end
						end
						local title = col["title"] and (row[col["title"]] or "") or ""
						local nc = col["notes_count"] and tonumber(row[col["notes_count"]]) or nil
						if title ~= "" then
							if nc then
								local tk = title .. "\t" .. tostring(math.floor(nc + 0.5))
								if not radar_db.by_title_notes[tk] then
									radar_db.by_title_notes[tk] = entry
								end
							end
							if not radar_db.by_title[title] then
								radar_db.by_title[title] = entry
							end
						end
					end
				end
			end
		end

		-- Separated lightweight estimate DB (est_<source>.lua / est_<source>.csv, supports sharded)
		local est_db = nil
		local est_loaded_path = nil
		local est_parts_cnt = 0
		if not est_hide then
			local est_lua_name = "est_" .. est_src_key .. ".lua"
			for _, p in ipairs(collect_candidates(est_lua_name)) do
				local db, _, pcnt = load_lua_db_at(p)
				if db then
					est_db = db
					est_loaded_path = p
					est_parts_cnt = pcnt
					break
				end
			end
			if not est_db then
				local est_csv_name = "est_" .. est_src_key .. ".csv"
				local eline_iter = nil
				for _, p in ipairs(collect_candidates(est_csv_name)) do
					eline_iter = open_line_iter(p)
					if eline_iter then
						est_loaded_path = p
						break
					end
				end
				if eline_iter then
					est_db = {
						by_sha256 = {},
						by_md5 = {},
						by_title_notes = {},
						by_title = {},
					}
					local col = nil
					local max_needed_col = 0
					local line_no = 0
					for raw_line in eline_iter do
						line_no = line_no + 1
						local line = trim_cr(raw_line)
						if line_no == 1 then
							if #line >= 3 and string.byte(line, 1) == 239 and string.byte(line, 2) == 187 and string.byte(line, 3) == 191 then
								line = string.sub(line, 4)
							end
							local hdr = parse_csv_line_nopattern(line, nil)
							col = {}
							for idx, name in ipairs(hdr) do
								col[name] = idx
							end
							local needed = {"sha256", "md5", "title", "notes_count", "est_level", "est_confidence", "bmsir_est_level", "bmsir_confidence", "est_easy", "est_easy_conf", "est_hard", "est_hard_conf"}
							for _, k in ipairs(needed) do
								if col[k] and col[k] > max_needed_col then max_needed_col = col[k] end
							end
							if max_needed_col == 0 then max_needed_col = nil end
						elseif line ~= "" and col then
							local row = parse_csv_line_nopattern(line, max_needed_col)
							local est_idx = col["est_level"] or col["bmsir_est_level"]
							local conf_idx = col["est_confidence"] or col["bmsir_confidence"]
							local est_e_idx = col["est_easy"]
							local est_h_idx = col["est_hard"]
							local est_val = est_idx and trim_ws(row[est_idx] or "") or ""
							local est_e_val = est_e_idx and trim_ws(row[est_e_idx] or "") or ""
							local est_h_val = est_h_idx and trim_ws(row[est_h_idx] or "") or ""
							if est_val ~= "" or est_e_val ~= "" or est_h_val ~= "" then
								local eentry = {
									est_val,
									conf_idx and trim_ws(row[conf_idx] or "") or "",
								}
								if est_e_val ~= "" or est_h_val ~= "" then
									eentry[3] = est_e_val
									eentry[4] = col["est_easy_conf"] and trim_ws(row[col["est_easy_conf"]] or "") or ""
									eentry[5] = est_h_val
									eentry[6] = col["est_hard_conf"] and trim_ws(row[col["est_hard_conf"]] or "") or ""
								end
								if not is_luaj then
									local sha = col["sha256"] and string.lower(row[col["sha256"]] or "") or ""
									local md5 = col["md5"] and string.lower(row[col["md5"]] or "") or ""
									if sha ~= "" then est_db.by_sha256[sha] = eentry end
									if md5 ~= "" then est_db.by_md5[md5] = eentry end
								end
								local title = col["title"] and (row[col["title"]] or "") or ""
								local nc = col["notes_count"] and tonumber(row[col["notes_count"]]) or nil
								if title ~= "" then
									if nc then
										local tk = title .. "\t" .. tostring(math.floor(nc + 0.5))
										if not est_db.by_title_notes[tk] then est_db.by_title_notes[tk] = eentry end
									end
									if not est_db.by_title[title] then est_db.by_title[title] = eentry end
								end
							end
						end
					end
				end
			end
		end

		if print then
			if loaded_path then
				local tcnt = 0
				if radar_db and radar_db.by_title then
					for _ in pairs(radar_db.by_title) do tcnt = tcnt + 1 end
				end
				print("[bms-radar] loaded=" .. tostring(loaded_path) .. " (parts=" .. tostring(loaded_parts_cnt) .. ") titles=" .. tostring(tcnt) .. " est=" .. tostring(est_loaded_path or "none") .. " (parts=" .. tostring(est_parts_cnt) .. ")")
			else
				local sample_cands = collect_candidates("radar.lua")
				local head = {}
				for i = 1, math.min(4, #sample_cands) do head[i] = sample_cands[i] end
				local function probe_open(fname)
					for _, p in ipairs(collect_candidates(fname)) do
						local tf = io.open(p, "r")
						if tf then tf:close(); return "OK(" .. p .. ")" end
					end
					return "NIL"
				end
				print("[bms-radar] DB NOT FOUND! probe[.gitkeep=" .. probe_open(".gitkeep") .. ", est_komasan.lua=" .. probe_open("est_komasan.lua") .. "] err=" .. tostring(last_load_err or first_open_err) .. " tried=" .. table.concat(head, " | "))
			end
		end

		local est_source_label = ""
		if not est_hide then
			if est_src_key == "komasan" then
				est_source_label = "komasan EST"
			elseif est_src_key == "walkure" then
				est_source_label = "walkure EST"
			else
				est_source_label = "keiz EST"
			end
		end

		local ANIM_DUR_MS = 100
		local ANIM_DUR_SEC = ANIM_DUR_MS / 1000.0
		local HALF_PI = math.pi * 0.5
		local fallback_clock = 0
		local function get_now_sec()
			if os and os.clock then
				return os.clock()
			end
			fallback_clock = fallback_clock + (1.0 / 60.0)
			return fallback_clock
		end

		local current = {
			key = "",
			raw_sha = nil,
			raw_md5 = nil,
			raw_title = nil,
			raw_nc = -999999,
			is_song = false,
			found = false,
			est_level = "",
			has_multi = false,
			est_easy = "",
			est_normal = "",
			est_hard = "",
			dominant = 0,
			active_color = 0,
			color_pos = 0,
			max_v = 0,
			zoom_tier = 1,
			display_tier = 1,
			zoom_step = 50.0,
			display_step = 50.0,
			max_r = 180.0,
			has_prev = false,
			values = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
			display = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
			val_int = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
			val_str = {"--", "--", "--", "--", "--", "--", "--", "--", "--", "--"},
			val_over200 = {false, false, false, false, false, false, false, false, false, false},
			tn_str = "",
			ave_str = "",
			peak_str = "",
			end_str = "",
			last_total = -1,
			last_nc = -1,
			last_ave = -999,
			last_peak = -999,
			last_end = -999,
			tri_case = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
			edge_vis = {false, false, false, false, false, false, false, false, false, false},
			dot_vis = {false, false, false, false, false, false, false, false, false, false},
			color_ms = 500,
			dot_ms = {10, 10, 10, 10, 10, 10, 10, 10, 10, 10},
			tri_q_ms = {500, 500, 500, 500, 500, 500, 500, 500, 500, 500},
			tri_s_ms = {10, 10, 10, 10, 10, 10, 10, 10, 10, 10},
			edge_ms = {5, 5, 5, 5, 5, 5, 5, 5, 5, 5},
		}
		local anim = {
			active = false,
			start_sec = 0,
			from = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
			to = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0},
			color_from = 0,
			color_diff = 0,
			step_from = 50.0,
			step_to = 50.0,
			tier_from = 1,
		}
		local on_selection_updated = nil
		local on_frame_tick = nil
		local on_every_frame = nil

		local function sync_display_strings()
			if not current.found then
				for i = 1, #RADAR_AXES do
					current.val_int[i] = 0
					current.val_str[i] = "--"
					current.val_over200[i] = false
				end
			else
				for i = 1, #RADAR_AXES do
					local iv = math.floor(current.display[i] + 0.5)
					current.val_int[i] = iv
					current.val_str[i] = tostring(iv)
					current.val_over200[i] = (iv > 200)
				end
			end
		end

		local function update_radar_selection()
			if main_state.option then
				current.is_song = main_state.option(2) and true or false
			else
				current.is_song = true
			end

			local total = (main_state and main_state.number) and (main_state.number(368) or -1) or -1
			local nc = (main_state and main_state.number) and (main_state.number(74) or -1) or -1
			if total ~= current.last_total or nc ~= current.last_nc then
				current.last_total = total
				current.last_nc = nc
				if total > 0 and nc > 0 then
					current.tn_str = string.format("T/N %.3f", total / nc)
				else
					current.tn_str = ""
				end
			end

			local ave_i = (main_state and main_state.number) and (main_state.number(364) or -1) or -1
			if ave_i ~= current.last_ave then
				current.last_ave = ave_i
				current.ave_str = (ave_i >= 0) and string.format("AVE %d", ave_i) or ""
			end

			local peak_i = (main_state and main_state.number) and (main_state.number(360) or -1) or -1
			if peak_i ~= current.last_peak then
				current.last_peak = peak_i
				current.peak_str = (peak_i >= 0) and string.format("PEAK %d", peak_i) or ""
			end

			local end_i = (main_state and main_state.number) and (main_state.number(362) or -1) or -1
			if end_i ~= current.last_end then
				current.last_end = end_i
				current.end_str = (end_i >= 0) and string.format("END %d", end_i) or ""
			end

			local raw_sha = is_luaj and "" or (main_state.text(1031) or "")
			local raw_md5 = is_luaj and "" or (main_state.text(1030) or "")
			local title = main_state.text(12) or ""
			if raw_sha ~= current.raw_sha or raw_md5 ~= current.raw_md5 or title ~= current.raw_title or nc ~= current.raw_nc then
				current.raw_sha = raw_sha
				current.raw_md5 = raw_md5
				current.raw_title = title
				current.raw_nc = nc
				local sha = (raw_sha ~= "") and string.lower(raw_sha) or ""
				local md5 = (raw_md5 ~= "") and string.lower(raw_md5) or ""

				local entry = nil
				if sha ~= "" and radar_db.by_sha256 then
					entry = radar_db.by_sha256[sha]
				end
				if not entry and md5 ~= "" and radar_db.by_md5 then
					entry = radar_db.by_md5[md5]
				end
				if not entry and title ~= "" then
					if nc >= 0 and radar_db.by_title_notes then
						entry = radar_db.by_title_notes[title .. "\t" .. tostring(nc)]
					end
					if not entry and radar_db.by_title then
						entry = radar_db.by_title[title]
					end
				end

				local function format_est_str(est, conf)
					if type(est) ~= "string" or est == "" then return "" end
					local base = est
					if string.match(est, "^[+-]?%d") then
						base = "★" .. est
					end
					if conf == "中" or conf == "低" then
						return base .. "(" .. conf .. ")"
					end
					return base
				end

				if entry then
					current.found = true
					for idx_ax, ax in ipairs(RADAR_AXES) do
						local raw_v = entry[idx_ax]
						if raw_v == nil then raw_v = entry[ax.key] end
						current.values[idx_ax] = clamp_score(raw_v)
					end
					if est_hide then
						current.has_multi = false
						current.est_easy = ""
						current.est_normal = ""
						current.est_hard = ""
						current.est_level = ""
					else
						local e_n_raw, e_nc_raw, e_e_raw, e_ec_raw, e_h_raw, e_hc_raw = nil, nil, nil, nil, nil, nil
						if est_db then
							local est_entry = nil
							if sha ~= "" and est_db.by_sha256 then
								est_entry = est_db.by_sha256[sha]
							end
							if not est_entry and md5 ~= "" and est_db.by_md5 then
								est_entry = est_db.by_md5[md5]
							end
							if not est_entry and title ~= "" then
								if nc >= 0 and est_db.by_title_notes then
									est_entry = est_db.by_title_notes[title .. "\t" .. tostring(nc)]
								end
								if not est_entry and est_db.by_title then
									est_entry = est_db.by_title[title]
								end
							end
							if est_entry then
								e_n_raw, e_nc_raw = est_entry[1], est_entry[2]
								e_e_raw, e_ec_raw = est_entry[3], est_entry[4]
								e_h_raw, e_hc_raw = est_entry[5], est_entry[6]
							end
						else
							e_n_raw, e_nc_raw = entry[11], entry[12]
							e_e_raw, e_ec_raw = entry[13], entry[14]
							e_h_raw, e_hc_raw = entry[15], entry[16]
						end
						local est_n = format_est_str(e_n_raw, e_nc_raw)
						local est_e = format_est_str(e_e_raw, e_ec_raw)
						local est_h = format_est_str(e_h_raw, e_hc_raw)
						if est_e ~= "" or est_h ~= "" then
							current.has_multi = true
							current.est_easy = est_e
							current.est_normal = est_n
							current.est_hard = est_h
							current.est_level = est_n
						else
							current.has_multi = false
							current.est_easy = ""
							current.est_normal = ""
							current.est_hard = ""
							current.est_level = est_n
						end
					end
				else
					current.found = false
					current.has_multi = false
					current.est_easy = ""
					current.est_normal = ""
					current.est_hard = ""
					current.est_level = ""
					for idx_ax = 1, #RADAR_AXES do
						current.values[idx_ax] = 0
					end
				end

				if use_anim then
					for idx_ax = 1, #RADAR_AXES do
						anim.from[idx_ax] = current.display[idx_ax]
						anim.to[idx_ax] = current.values[idx_ax]
					end
					anim.start_sec = get_now_sec()
					anim.active = true

					if on_selection_updated then
						on_selection_updated()
					end
				else
					for idx_ax = 1, #RADAR_AXES do
						current.display[idx_ax] = current.values[idx_ax]
					end
					sync_display_strings()
					anim.active = false
					if on_selection_updated then
						on_selection_updated()
					end
					if on_frame_tick then
						on_frame_tick(1.0, 1.0, true)
					end
				end
			end

			if anim.active then
				local elapsed = get_now_sec() - anim.start_sec
				if elapsed < 0 then elapsed = ANIM_DUR_SEC end
				local t = elapsed / ANIM_DUR_SEC
				local finished = false
				if t >= 1.0 - 1e-6 then
					t = 1.0
					anim.active = false
					finished = true
				end
				local ease = 0.65 * math.sin(t * HALF_PI) + 0.35 * t
				if finished then
					for idx_ax = 1, #RADAR_AXES do
						current.display[idx_ax] = anim.to[idx_ax]
					end
				else
					for idx_ax = 1, #RADAR_AXES do
						current.display[idx_ax] = anim.from[idx_ax] + (anim.to[idx_ax] - anim.from[idx_ax]) * ease
					end
				end
				sync_display_strings()
				if on_frame_tick then
					on_frame_tick(ease, t, finished)
				end
			end

			if on_every_frame then
				on_every_frame()
			end
		end

		-- beatoraja (LuaJ) scales SkinTextFont directly to dst.h, making text appear ~25-30% larger than BMZ Player
		local function adj_text_h(h)
			return is_luaj and math.floor(h * 0.78 + 0.5) or h
		end

		local TEXT_OUTLINE_OFFSETS = use_lite and {} or {
			{dx = 0, dy = -1, a = 255}, {dx = 0, dy = 1, a = 255},
			{dx = -1, dy = 0, a = 255}, {dx = 1, dy = 0, a = 255},
		}

		if use_bar then
			parts.customTimers = {
				{id = TIMER_RADAR, timer = update_radar_selection},
			}
			parts.source = {
				{id = "default-chart-radar-bg",  path = "customize/advanced/bms-radar/assets/radar_bg.png"},
				{id = "default-chart-radar-bar", path = "customize/advanced/bms-radar/assets/radar_bar.png"},
			}
			parts.image = {
				{id = "default_chart_radar_bg", src = "default-chart-radar-bg", x = 0, y = 0, w = -1, h = -1},
			}
			parts.graph = {}
			parts.value = {}
			parts.text = {}
			parts.destination = {
				{id = "default_chart_radar_bg", op = {2}, dst = {{x = parts_position.x, y = parts_position.y, w = 417, h = 224}}},
			}

			-- Top chart stats strip: T/N / AVE / PEAK / END (mirrors radar bottom-left readouts)
			local bar_stat_y = parts_position.y + (is_luaj and 203 or 201)
			local bar_stat_h = adj_text_h(16)
			local BAR_TOP_SPECS = {
				{id = "default_chart_bar_tn_val",   x = 14,  w = 104, r = 215, g = 240, b = 255, get = function() return current.tn_str end},
				{id = "default_chart_bar_ave_val",  x = 132, w = 84,  r = 205, g = 230, b = 250, get = function() return current.ave_str end},
				{id = "default_chart_bar_peak_val", x = 224, w = 96,  r = 255, g = 195, b = 195, get = function() return current.peak_str end},
				{id = "default_chart_bar_end_val",  x = 328, w = 84,  r = 255, g = 235, b = 175, get = function() return current.end_str end},
			}
			for _, sp in ipairs(BAR_TOP_SPECS) do
				table.insert(parts.text, {
					id = sp.id,
					font = "font-default-commonparts-mgenplus-1c-bold",
					size = 13,
					align = 0,
					value = sp.get,
				})
				local top_draw = function() return sp.get() ~= "" end
				for _, off in ipairs(TEXT_OUTLINE_OFFSETS) do
					table.insert(parts.destination, {
						id = sp.id,
						op = {2},
						draw = top_draw,
						dst = {{x = parts_position.x + sp.x + off.dx, y = bar_stat_y + off.dy, w = sp.w, h = bar_stat_h, r = 0, g = 0, b = 0, a = off.a}},
					})
				end
				table.insert(parts.destination, {
					id = sp.id,
					op = {2},
					draw = top_draw,
					dst = {{x = parts_position.x + sp.x, y = bar_stat_y, w = sp.w, h = bar_stat_h, r = sp.r, g = sp.g, b = sp.b}},
				})
			end

			local BAR_AXIS_MAP = {1, 2, 9, 8, 5, 6, 4, 7, 10, 3}
			local bar_val_h = adj_text_h(13)
			for row_i, idx_ax in ipairs(BAR_AXIS_MAP) do
				local ax = RADAR_AXES[idx_ax]
				local key = ax.key
				local bar_id = "default_chart_radar_bar_" .. key
				local val_id = "default_chart_radar_val_" .. key
				local row_y = parts_position.y + (162 - (row_i - 1) * 17)

				table.insert(parts.graph, {
					id = bar_id,
					src = "default-chart-radar-bar",
					x = 0,
					y = 0,
					w = 270,
					h = 16,
					angle = 0,
					value = function()
						if not current.found and not anim.active then return 0 end
						return current.display[idx_ax] / RADAR_MAX
					end,
				})

				table.insert(parts.text, {
					id = val_id,
					font = "font-default-commonparts-mgenplus-1c-bold",
					size = 12,
					align = 2,
					value = function()
						return current.val_str[idx_ax]
					end,
				})

				table.insert(parts.destination, {
					id = bar_id,
					op = {2},
					dst = {{x = parts_position.x + 97, y = row_y, w = 270, h = 10, r = ax.r, g = ax.g, b = ax.b}},
				})
				table.insert(parts.destination, {
					id = val_id,
					op = {2},
					dst = {{x = parts_position.x + 412, y = row_y - 1, w = 44, h = bar_val_h}},
				})
			end
		else
			-- Decagon radar chart mode (continuous vertices via customTimers + keyframe dst)
			-- Clockwise vertex index (1..10) -> RADAR_AXES index (1..10)
			-- 物量 -> 瞬間密度 -> 軸 -> ディレイ -> スクラッチ -> ギミック -> LN(長押し) -> 縦連 -> ガチ押し -> 同時押し
			local OCT_AXIS_MAP = {1, 2, 9, 8, 5, 6, 4, 7, 10, 3}
			local CENTER_X = parts_position.x + 212
			local CENTER_Y = parts_position.y + 112
			local R_FRAME = 72.0
			local R_MAX = 180.0
			local TRI_W = 184
			local TRI_H = 120
			local TRI_Q_N = 128
			local EDGE_SEG_N = use_lite and 48 or 80
			local START_DEG = -18
			local STEP_DEG = 36
			local DEG_TO_RAD = math.pi / 180.0
			local RAD_TO_DEG = 180.0 / math.pi
			local SIN36 = math.sin(36.0 * DEG_TO_RAD)
			local COS36 = math.cos(36.0 * DEG_TO_RAD)

			local VERTEX_THETA_DEG = {}
			local VERTEX_ALPHA_DEG = {}
			local VERTEX_UX = {}
			local VERTEX_UY = {}
			for v = 1, 10 do
				local theta = START_DEG + (v - 1) * STEP_DEG
				local rad = theta * DEG_TO_RAD
				VERTEX_THETA_DEG[v] = theta
				VERTEX_ALPHA_DEG[v] = 90 - theta
				VERTEX_UX[v] = math.sin(rad)
				VERTEX_UY[v] = math.cos(rad)
			end

			local function clamp_num(val, lo, hi)
				if val < lo then return lo end
				if val > hi then return hi end
				return val
			end

			local function atan2_deg(y, x)
				if x > 0.0 then
					return math.atan(y / x) * RAD_TO_DEG
				elseif x < 0.0 then
					if y >= 0.0 then
						return (math.atan(y / x) + math.pi) * RAD_TO_DEG
					else
						return (math.atan(y / x) - math.pi) * RAD_TO_DEG
					end
				elseif y > 0.0 then
					return 90.0
				elseif y < 0.0 then
					return -90.0
				else
					return 0.0
				end
			end

			local function safe_set_timer(timer_id, now, elapsed_ms)
				local start_us = now - elapsed_ms * 1000
				local tov = main_state.timer_off_value
				if tov ~= nil and start_us == tov then
					start_us = start_us + 1
				end
				main_state.set_timer(timer_id, start_us)
			end

			local OCT_STAR_SLOTS = {
				{x = 158, y = 201}, -- 1: notes (物量)
				{x = 272, y = 201}, -- 2: peak (瞬間密度)
				{x = 304, y = 156}, -- 3: axis (軸)
				{x = 352, y = 110}, -- 4: delay (ディレイ)
				{x = 350, y = 64},  -- 5: scratch (スクラッチ)
				{x = 270, y = 22},  -- 6: gimmick (ギミック)
				{x = 118, y = 22},  -- 7: ln (LN(長押し))
				{x = 92,  y = 64},  -- 8: jack (縦連)
				{x = 54,  y = 110}, -- 9: gachi (ガチ押し)
				{x = 68,  y = 156}, -- 10: chord (同時押し)
			}
			local OCT_VAL_SLOTS = {
				{x = 204, y = 185, align = 2}, -- 1: notes
				{x = 220, y = 185, align = 0}, -- 2: peak
				{x = 286, y = 139, align = 0}, -- 3: axis
				{x = 300, y = 93,  align = 0}, -- 4: delay
				{x = 286, y = 47,  align = 0}, -- 5: scratch
				{x = 220, y = 6,   align = 0}, -- 6: gimmick
				{x = 204, y = 6,   align = 2}, -- 7: ln
				{x = 138, y = 47,  align = 2}, -- 8: jack
				{x = 124, y = 93,  align = 2}, -- 9: gachi
				{x = 138, y = 139, align = 2}, -- 10: chord
			}

			local function resolve_zoom(found, max_v)
				if not found or max_v >= 151 then
					return 1, 50.0, R_MAX
				elseif max_v >= 101 then
					return 2, 37.5, R_FRAME
				elseif max_v >= 51 then
					return 3, 25.0, R_FRAME
				else
					return 4, 12.5, R_FRAME
				end
			end

			local function score_to_radius(v, step, max_r, allow_zero)
				if v <= 0.0 then return 0.0 end
				if v > RADAR_MAX then v = RADAR_MAX end
				local r = (v / step) * 18.0
				if not allow_zero and r < 1.5 then r = 1.5 end
				if r > max_r then r = max_r end
				return r
			end

			-- Tie-break priority when multiple axes share the max score (specialized axes first)
			local OCT_DOMINANT_ORDER = {4, 5, 6, 7, 10, 8, 9, 3, 2, 1}
			-- Hue-wheel order of RADAR_AXES indices:
			-- peak(赤) -> gachi(朱) -> chord(橙) -> jack(黄) -> axis(ライム) -> ln(緑) -> delay(シアン) -> notes(水色) -> gimmick(紫) -> scratch(ピンク)
			local HUE_WHEEL = {2, 10, 3, 7, 9, 4, 8, 1, 6, 5}
			local HUE_N = #HUE_WHEEL
			local HUE_HALF = HUE_N * 0.5
			local HUE_POS = {}
			for pos, ax_idx in ipairs(HUE_WHEEL) do
				HUE_POS[ax_idx] = pos
			end

			local TIMER_EDGE_COLOR = get_customTimer_id()
			local TIMER_TRI_Q = {}
			local TIMER_TRI_S = {}
			local TIMER_EDGE = {}
			local TIMER_DOT = {}
			for s = 1, 10 do
				if not use_wire then
					TIMER_TRI_Q[s] = get_customTimer_id()
					TIMER_TRI_S[s] = get_customTimer_id()
				end
				TIMER_EDGE[s] = get_customTimer_id()
				TIMER_DOT[s] = get_customTimer_id()
			end

			local function sync_color_state(active_c)
				if active_c == current.active_color then
					return
				end
				current.active_color = active_c
				if active_c >= 1 and active_c <= 10 then
					current.color_ms = (active_c - 1) * 1000 + 500
				end
			end

			local r_list = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0}
			local function update_geometry_from_display(animating)
				local cap_r
				if not animating then
					cap_r = current.max_r
				elseif current.display_tier >= 2 then
					cap_r = R_FRAME
				else
					cap_r = R_MAX
				end
				local max_disp_r = 0.0
				for v = 1, 10 do
					local ax_idx = OCT_AXIS_MAP[v]
					local r = score_to_radius(current.display[ax_idx], current.display_step, cap_r, animating or current.values[ax_idx] <= 0)
					r_list[v] = r
					if r > max_disp_r then
						max_disp_r = r
					end
				end
				if animating and anim.tier_from == 1 and current.zoom_tier >= 2 and current.display_tier == 1 and max_disp_r <= R_FRAME + 1e-6 then
					current.display_tier = current.zoom_tier
				end

				for v = 1, 10 do
					local r = r_list[v]
					if r > 0.0 then
						current.dot_vis[v] = true
						current.dot_ms[v] = clamp_num(math.floor(r * 100.0 + 0.5), 10, 17990)
					else
						current.dot_vis[v] = false
					end
				end

				for s = 1, 10 do
					local ra = r_list[s]
					local rb = r_list[(s % 10) + 1]
					if ra > 0.0 and rb > 0.0 then
						local rmax, rmin
						if ra >= rb then
							current.tri_case[s] = 1
							rmax = ra
							rmin = rb
						else
							current.tri_case[s] = 2
							rmax = rb
							rmin = ra
						end
						local scale_s = rmax / R_MAX
						local q = rmin / rmax
						local q_idx = clamp_num(math.floor(q * TRI_Q_N - 0.5), 0, TRI_Q_N - 1)
						current.tri_q_ms[s] = q_idx * 1000 + 500
						current.tri_s_ms[s] = clamp_num(math.floor(scale_s * 10000.0 + 0.5), 10, 9990)
					else
						current.tri_case[s] = 0
					end

					if ra > 0.0 or rb > 0.0 then
						current.edge_vis[s] = true
						local rmax = (ra >= rb) and ra or rb
						local scale_s = rmax / R_MAX
						local p = rb / (ra + rb)
						local k = clamp_num(math.floor(p * EDGE_SEG_N + 0.5), 0, EDGE_SEG_N)
						local t_local = clamp_num(math.floor(scale_s * 900.0 + 0.5), 5, 895)
						current.edge_ms[s] = k * 1000 + t_local
					else
						current.edge_vis[s] = false
					end
				end
			end

			on_every_frame = function()
				local now_aligned = math.floor(main_state.time() / 1000) * 1000
				if current.active_color >= 1 and current.active_color <= 10 then
					safe_set_timer(TIMER_EDGE_COLOR, now_aligned, current.color_ms)
				end
				for v = 1, 10 do
					if current.dot_vis[v] then
						safe_set_timer(TIMER_DOT[v], now_aligned, current.dot_ms[v])
					end
				end
				for s = 1, 10 do
					if not use_wire and current.tri_case[s] ~= 0 then
						safe_set_timer(TIMER_TRI_Q[s], now_aligned, current.tri_q_ms[s])
						safe_set_timer(TIMER_TRI_S[s], now_aligned, current.tri_s_ms[s])
					end
					if current.edge_vis[s] then
						safe_set_timer(TIMER_EDGE[s], now_aligned, current.edge_ms[s])
					end
				end
			end

			on_selection_updated = function()
				local prev_tier = current.display_tier
				local prev_step = current.display_step
				if not current.found then
					current.dominant = 0
					current.max_v = 0
					anim.color_from = current.color_pos
					anim.color_diff = 0
				else
					local max_v = 0
					local dom = 0
					for _, ax_idx in ipairs(OCT_DOMINANT_ORDER) do
						local v = current.values[ax_idx]
						if v > max_v then
							max_v = v
							dom = ax_idx
						end
					end
					current.dominant = dom
					current.max_v = max_v

					local to_pos = HUE_POS[dom] or 1
					if current.color_pos == 0 then
						anim.color_from = to_pos
						anim.color_diff = 0
						current.color_pos = to_pos
						sync_color_state(dom)
					else
						local diff = to_pos - current.color_pos
						if diff > HUE_HALF then
							diff = diff - HUE_N
						elseif diff < -HUE_HALF then
							diff = diff + HUE_N
						end
						anim.color_from = current.color_pos
						anim.color_diff = diff
					end
				end

				local tier, step, max_r = resolve_zoom(current.found, current.max_v)
				current.zoom_tier = tier
				current.zoom_step = step
				current.max_r = max_r

				anim.tier_from = current.has_prev and prev_tier or tier
				anim.step_from = current.has_prev and prev_step or step
				anim.step_to = step
				current.has_prev = true

				if not use_anim or anim.tier_from == tier or tier == 1 or anim.tier_from >= 2 then
					current.display_tier = tier
				else
					current.display_tier = 1
				end
				if not use_anim then
					current.display_step = step
				else
					current.display_step = anim.step_from
				end
			end

			on_frame_tick = function(ease, t, finished)
				if finished then
					current.display_step = anim.step_to
					current.display_tier = current.zoom_tier
				else
					current.display_step = anim.step_from + (anim.step_to - anim.step_from) * ease
				end
				update_geometry_from_display(not finished)
				if finished and not current.found then
					sync_color_state(0)
					current.color_pos = 0
					return
				end
				if anim.color_from > 0 then
					if finished and current.found and current.dominant > 0 then
						current.color_pos = HUE_POS[current.dominant] or 1
						sync_color_state(current.dominant)
					else
						local cur_pos = anim.color_from + anim.color_diff * t
						local norm_pos = ((cur_pos - 1.0) % HUE_N) + 1.0
						current.color_pos = norm_pos
						local rounded = math.floor(norm_pos + 0.5)
						local wheel_idx = ((rounded - 1) % HUE_N) + 1
						local disp_c = HUE_WHEEL[wheel_idx]
						if disp_c ~= current.active_color then
							sync_color_state(disp_c)
						end
					end
				end
			end

			parts.customTimers = {
				{id = TIMER_EDGE_COLOR},
			}
			for s = 1, 10 do
				if not use_wire then
					table.insert(parts.customTimers, {id = TIMER_TRI_Q[s]})
					table.insert(parts.customTimers, {id = TIMER_TRI_S[s]})
				end
				table.insert(parts.customTimers, {id = TIMER_EDGE[s]})
				table.insert(parts.customTimers, {id = TIMER_DOT[s]})
			end
			table.insert(parts.customTimers, {id = TIMER_RADAR, timer = update_radar_selection})

			parts.source = {
				{id = "default-chart-oct-bg",         path = "customize/advanced/bms-radar/assets/oct_bg.png"},
				{id = "default-chart-oct-bg-mid",     path = "customize/advanced/bms-radar/assets/oct_bg_mid.png"},
				{id = "default-chart-oct-bg-low",     path = "customize/advanced/bms-radar/assets/oct_bg_low.png"},
				{id = "default-chart-oct-bg-min",     path = "customize/advanced/bms-radar/assets/oct_bg_min.png"},
				{id = "default-chart-oct-fg",         path = "customize/advanced/bms-radar/assets/oct_fg.png"},
				{id = "default-chart-oct-title",      path = "customize/advanced/bms-radar/assets/oct_title.png"},
				{id = "default-chart-oct-est-label",  path = "customize/advanced/bms-radar/assets/oct_est_label.png"},
				{id = "default-chart-oct-scale-high", path = "customize/advanced/bms-radar/assets/oct_scale_high.png"},
				{id = "default-chart-oct-scale-mid",  path = "customize/advanced/bms-radar/assets/oct_scale_mid.png"},
				{id = "default-chart-oct-scale-low",  path = "customize/advanced/bms-radar/assets/oct_scale_low.png"},
				{id = "default-chart-oct-scale-min",  path = "customize/advanced/bms-radar/assets/oct_scale_min.png"},
				{id = "default-chart-oct-star",       path = "customize/advanced/bms-radar/assets/oct_star.png"},
				{id = "default-chart-oct-edge",       path = "customize/advanced/bms-radar/assets/oct_edge.png"},
				{id = "default-chart-oct-dot",        path = "customize/advanced/bms-radar/assets/oct_dot.png"},
			}
			if not use_wire then
				table.insert(parts.source, {id = "default-chart-oct-tri-a", path = "customize/advanced/bms-radar/assets/oct_tri_a.png"})
				table.insert(parts.source, {id = "default-chart-oct-tri-b", path = "customize/advanced/bms-radar/assets/oct_tri_b.png"})
			end
			if use_lite then
				table.insert(parts.source, {id = "default-chart-oct-num", path = "customize/advanced/default_chart/num.png"})
			end
			parts.image = {
				{id = "default_chart_oct_bg",         src = "default-chart-oct-bg",         x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_bg_mid",     src = "default-chart-oct-bg-mid",     x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_bg_low",     src = "default-chart-oct-bg-low",     x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_bg_min",     src = "default-chart-oct-bg-min",     x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_fg",         src = "default-chart-oct-fg",         x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_title",      src = "default-chart-oct-title",      x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_est_label",  src = "default-chart-oct-est-label",  x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_scale_high", src = "default-chart-oct-scale-high", x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_scale_mid",  src = "default-chart-oct-scale-mid",  x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_scale_low",  src = "default-chart-oct-scale-low",  x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_scale_min",  src = "default-chart-oct-scale-min",  x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_star",       src = "default-chart-oct-star",       x = 0, y = 0, w = -1, h = -1},
				{id = "default_chart_oct_edge",       src = "default-chart-oct-edge",       x = 0, y = 0, w = 16, h = 60, divx = 1, divy = 10, cycle = 10000, timer = TIMER_EDGE_COLOR},
				{id = "default_chart_oct_dot",        src = "default-chart-oct-dot",        x = 0, y = 0, w = 8,  h = 80, divx = 1, divy = 10, cycle = 10000, timer = TIMER_EDGE_COLOR},
			}
			if not use_wire then
				for s = 1, 10 do
					table.insert(parts.image, {
						id = "default_chart_oct_tri_a_" .. (s - 1),
						src = "default-chart-oct-tri-a",
						x = 0, y = 0, w = 2944, h = 960,
						divx = 16, divy = 8, cycle = 128000, timer = TIMER_TRI_Q[s],
					})
					table.insert(parts.image, {
						id = "default_chart_oct_tri_b_" .. (s - 1),
						src = "default-chart-oct-tri-b",
						x = 0, y = 0, w = 2944, h = 960,
						divx = 16, divy = 8, cycle = 128000, timer = TIMER_TRI_Q[s],
					})
				end
			end

			parts.value = {}
			parts.text = {}
			parts.destination = {
				{id = "default_chart_oct_bg",     op = {2}, draw = function() return current.display_tier == 1 end, dst = {{x = parts_position.x, y = parts_position.y, w = 417, h = 224}}},
				{id = "default_chart_oct_bg_mid", op = {2}, draw = function() return current.display_tier == 2 end, dst = {{x = parts_position.x, y = parts_position.y, w = 417, h = 224}}},
				{id = "default_chart_oct_bg_low", op = {2}, draw = function() return current.display_tier == 3 end, dst = {{x = parts_position.x, y = parts_position.y, w = 417, h = 224}}},
				{id = "default_chart_oct_bg_min", op = {2}, draw = function() return current.display_tier == 4 end, dst = {{x = parts_position.x, y = parts_position.y, w = 417, h = 224}}},
			}

			-- Layer 1: Continuous polygon fill (skipped completely in ultra-light wireframe mode)
			if not use_wire then
				for s = 1, 10 do
				local img_a_id = "default_chart_oct_tri_a_" .. (s - 1)
				local img_b_id = "default_chart_oct_tri_b_" .. (s - 1)
				local alpha_a = VERTEX_ALPHA_DEG[s]
				local alpha_b = VERTEX_ALPHA_DEG[(s % 10) + 1]
				local t_s = TIMER_TRI_S[s]
				if use_lite then
					-- Lightweight mode: single uniform cyan fill (20 objects total instead of 200)
					local kf_a0 = {time = 0, x = CENTER_X, y = CENTER_Y, w = 0, h = 0, angle = alpha_a, r = 95, g = 205, b = 255}
					local kf_b0 = {time = 0, x = CENTER_X, y = CENTER_Y, w = 0, h = 0, angle = alpha_b, r = 95, g = 205, b = 255}
					local draw_a = function() return current.is_song and current.active_color > 0 and current.tri_case[s] == 1 end
					local draw_b = function() return current.is_song and current.active_color > 0 and current.tri_case[s] == 2 end
					table.insert(parts.destination, {
						id = img_a_id,
						timer = t_s,
						center = 7,
						loop = 10000,
						filter = 0,
						draw = draw_a,
						dst = {kf_a0, {time = 10000, y = CENTER_Y - TRI_H, w = TRI_W, h = TRI_H}},
					})
					table.insert(parts.destination, {
						id = img_b_id,
						timer = t_s,
						center = 1,
						loop = 10000,
						filter = 0,
						draw = draw_b,
						dst = {kf_b0, {time = 10000, w = TRI_W, h = TRI_H}},
					})
				else
					for c = 1, #RADAR_AXES do
						local ax = RADAR_AXES[c]
						local kf_a0 = {time = 0, x = CENTER_X, y = CENTER_Y, w = 0, h = 0, angle = alpha_a}
						local kf_b0 = {time = 0, x = CENTER_X, y = CENTER_Y, w = 0, h = 0, angle = alpha_b}
						if ax.r ~= 255 then kf_a0.r = ax.r; kf_b0.r = ax.r end
						if ax.g ~= 255 then kf_a0.g = ax.g; kf_b0.g = ax.g end
						if ax.b ~= 255 then kf_a0.b = ax.b; kf_b0.b = ax.b end
						local draw_a = function() return current.is_song and current.active_color == c and current.tri_case[s] == 1 end
						local draw_b = function() return current.is_song and current.active_color == c and current.tri_case[s] == 2 end
						table.insert(parts.destination, {
							id = img_a_id,
							timer = t_s,
							center = 7,
							loop = 10000,
							filter = 1,
							draw = draw_a,
							dst = {kf_a0, {time = 10000, y = CENTER_Y - TRI_H, w = TRI_W, h = TRI_H}},
						})
						table.insert(parts.destination, {
							id = img_b_id,
							timer = t_s,
							center = 1,
							loop = 10000,
							filter = 1,
							draw = draw_b,
							dst = {kf_b0, {time = 10000, w = TRI_W, h = TRI_H}},
						})
					end
				end
			end
			end

			-- Layer 2: Continuous outer edges (equal-ratio segments x linear radius scaling, midpoint pivot)
			for s = 1, 10 do
				local nb = (s % 10) + 1
				local alpha_a = VERTEX_ALPHA_DEG[s]
				local ux_a = VERTEX_UX[s]
				local uy_a = VERTEX_UY[s]
				local ux_b = VERTEX_UX[nb]
				local uy_b = VERTEX_UY[nb]
				local t_e = TIMER_EDGE[s]
				local dst_edge = {}
				for k = 0, EDGE_SEG_N do
					local p = k / EDGE_SEG_N
					local ra_u = 1.0 - p
					local rb_u = p
					local m = (ra_u >= rb_u) and ra_u or rb_u
					local ra_max = R_MAX * (ra_u / m)
					local rb_max = R_MAX * (rb_u / m)
					local ax_max = CENTER_X + ra_max * ux_a
					local ay_max = CENTER_Y + ra_max * uy_a
					local bx_max = CENTER_X + rb_max * ux_b
					local by_max = CENTER_Y + rb_max * uy_b
					local mx_max = 0.5 * (ax_max + bx_max)
					local my_max = 0.5 * (ay_max + by_max)
					local dx = bx_max - ax_max
					local dy = by_max - ay_max
					local w_max = math.floor(math.sqrt(dx * dx + dy * dy) + 0.5)
					local delta_deg = atan2_deg(rb_u * SIN36, ra_u - rb_u * COS36)
					local edge_angle = math.floor(alpha_a - 180 + delta_deg + 0.5)
					table.insert(dst_edge, {time = k * 1000, x = CENTER_X, y = CENTER_Y - 3, w = 0, h = 6, angle = edge_angle})
					table.insert(dst_edge, {time = k * 1000 + 900, x = math.floor(mx_max - w_max * 0.5 + 0.5), y = math.floor(my_max + 0.5) - 3, w = w_max})
				end
				table.insert(parts.destination, {
					id = "default_chart_oct_edge",
					timer = t_e,
					center = 5,
					loop = EDGE_SEG_N * 1000 + 900,
					filter = 1,
					draw = function() return current.is_song and current.active_color > 0 and current.edge_vis[s] end,
					dst = dst_edge,
				})
			end

			-- Layer 3: Continuous vertex dots
			for v = 1, 10 do
				local ux = VERTEX_UX[v]
				local uy = VERTEX_UY[v]
				table.insert(parts.destination, {
					id = "default_chart_oct_dot",
					timer = TIMER_DOT[v],
					loop = 18000,
					filter = 1,
					draw = function() return current.is_song and current.active_color > 0 and current.dot_vis[v] end,
					dst = {
						{time = 0, x = CENTER_X - 4, y = CENTER_Y - 4, w = 8, h = 8},
						{time = 18000, x = math.floor(CENTER_X + R_MAX * ux + 0.5) - 4, y = math.floor(CENTER_Y + R_MAX * uy + 0.5) - 4},
					},
				})
			end

			-- Foreground axis labels, top-left title/EST badge, and top-right scale badge above radar polygon
			table.insert(parts.destination, {id = "default_chart_oct_fg", op = {2}, dst = {{x = parts_position.x, y = parts_position.y, w = 417, h = 224}}})
			table.insert(parts.destination, {id = "default_chart_oct_title", op = {2}, draw = function() return not current.has_multi and current.est_level == "" end, dst = {{x = parts_position.x + 12, y = parts_position.y + 200, w = 120, h = 20}}})
			table.insert(parts.destination, {id = "default_chart_oct_scale_high", op = {2}, draw = function() return current.display_tier == 1 end, dst = {{x = parts_position.x + 277, y = parts_position.y + 200, w = 136, h = 20}}})
			table.insert(parts.destination, {id = "default_chart_oct_scale_mid",  op = {2}, draw = function() return current.display_tier == 2 end, dst = {{x = parts_position.x + 277, y = parts_position.y + 200, w = 136, h = 20}}})
			table.insert(parts.destination, {id = "default_chart_oct_scale_low",  op = {2}, draw = function() return current.display_tier == 3 end, dst = {{x = parts_position.x + 277, y = parts_position.y + 200, w = 136, h = 20}}})
			table.insert(parts.destination, {id = "default_chart_oct_scale_min",  op = {2}, draw = function() return current.display_tier == 4 end, dst = {{x = parts_position.x + 277, y = parts_position.y + 200, w = 136, h = 20}}})

			-- Star marks next to highest-value axis(es)
			for v_idx = 1, 10 do
				local ax_i = OCT_AXIS_MAP[v_idx]
				local st = OCT_STAR_SLOTS[v_idx]
				table.insert(parts.destination, {
					id = "default_chart_oct_star",
					op = {2},
					draw = function() return current.found and current.max_v > 0 and current.values[ax_i] == current.max_v end,
					dst = {{x = parts_position.x + st.x, y = parts_position.y + st.y, w = 18, h = 18}},
				})
			end

			-- Score numbers in foreground:
			-- In lightweight/wireframe mode, use ultra-fast bitmap SkinNumber (parts.value) instead of TrueType SkinText!
			for v_idx = 1, 10 do
				local ax_i = OCT_AXIS_MAP[v_idx]
				local slot = OCT_VAL_SLOTS[v_idx]
				if use_lite then
					local num_id = "default_chart_oct_num_" .. ax_i
					local num_align = (slot.align == 0) and 1 or 0 -- SkinNumber: 0=right, 1=left
					local num_x = (slot.align == 0) and (parts_position.x + slot.x) or (parts_position.x + slot.x - 27)
					local num_y = parts_position.y + slot.y + 1
					table.insert(parts.value, {
						id = num_id,
						src = "default-chart-oct-num",
						x = 0, y = 0, w = 120, h = 16,
						divx = 10, align = num_align, digit = 3,
						value = function()
							return current.val_int[ax_i]
						end,
					})
					table.insert(parts.destination, {
						id = num_id,
						op = {2},
						draw = function() return current.found and not current.val_over200[ax_i] end,
						dst = {{x = num_x, y = num_y, w = 9, h = 12, r = 235, g = 250, b = 255}},
					})
					table.insert(parts.destination, {
						id = num_id,
						op = {2},
						draw = function() return current.found and current.val_over200[ax_i] end,
						dst = {{x = num_x, y = num_y, w = 9, h = 12, r = 255, g = 195, b = 90}},
					})
				else
					local txt_id = "default_chart_oct_val_" .. ax_i
					table.insert(parts.text, {
						id = txt_id,
						font = "font-default-commonparts-mgenplus-1c-bold",
						size = 14,
						align = slot.align,
						value = function()
							return current.val_str[ax_i]
						end,
					})

					for _, off in ipairs(TEXT_OUTLINE_OFFSETS) do
						table.insert(parts.destination, {
							id = txt_id,
							op = {2},
							dst = {{x = parts_position.x + slot.x + off.dx, y = parts_position.y + slot.y + off.dy, w = 46, h = 15, r = 0, g = 0, b = 0, a = off.a}},
						})
					end

					table.insert(parts.destination, {
						id = txt_id,
						op = {2},
						draw = function() return not current.val_over200[ax_i] end,
						dst = {{x = parts_position.x + slot.x, y = parts_position.y + slot.y, w = 46, h = 15, r = 235, g = 250, b = 255}},
					})
					table.insert(parts.destination, {
						id = txt_id,
						op = {2},
						draw = function() return current.val_over200[ax_i] end,
						dst = {{x = parts_position.x + slot.x, y = parts_position.y + slot.y, w = 46, h = 15, r = 255, g = 195, b = 90}},
					})
				end
			end

			-- Estimated difficulty source name badge in top-left corner when any estimate is shown
			table.insert(parts.text, {
				id = "default_chart_oct_est_src",
				font = "font-default-commonparts-mgenplus-1c-bold",
				size = 13,
				align = 0,
				value = function()
					return est_source_label
				end,
			})
			local est_src_draw = function() return est_source_label ~= "" and (current.has_multi or current.est_level ~= "") end
			local est_src_h = adj_text_h(15)
			for _, off in ipairs(TEXT_OUTLINE_OFFSETS) do
				table.insert(parts.destination, {
					id = "default_chart_oct_est_src",
					op = {2},
					draw = est_src_draw,
					dst = {{x = parts_position.x + 14 + off.dx, y = parts_position.y + 203 + off.dy, w = 140, h = est_src_h, r = 0, g = 0, b = 0, a = 255}},
				})
			end
			table.insert(parts.destination, {
				id = "default_chart_oct_est_src",
				op = {2},
				draw = est_src_draw,
				dst = {{x = parts_position.x + 14, y = parts_position.y + 203, w = 140, h = est_src_h, r = 180, g = 235, b = 255}},
			})

			-- Large BMS-IR estimated difficulty readout in top-left corner when available
			table.insert(parts.text, {
				id = "default_chart_oct_est_val",
				font = "font-default-commonparts-mgenplus-1c-bold",
				size = 22,
				align = 0,
				value = function()
					return current.est_level
				end,
			})
			local est_single_draw = function() return not current.has_multi and current.est_level ~= "" end
			local est_single_h = adj_text_h(24)
			for _, off in ipairs(TEXT_OUTLINE_OFFSETS) do
				table.insert(parts.destination, {
					id = "default_chart_oct_est_val",
					op = {2},
					draw = est_single_draw,
					dst = {{x = parts_position.x + 14 + off.dx, y = parts_position.y + 177 + off.dy, w = 160, h = est_single_h, r = 0, g = 0, b = 0, a = off.a}},
				})
			end
			table.insert(parts.destination, {
				id = "default_chart_oct_est_val",
				op = {2},
				draw = est_single_draw,
				dst = {{x = parts_position.x + 14, y = parts_position.y + 177, w = 160, h = est_single_h, r = 255, g = 240, b = 120}},
			})

			-- 3-row EASY(green) / NORMAL(blue) / HARD(red) estimated difficulty readout for komasan/walkure tables
			local OCT_MULTI_EST_SPECS = {
				{id = "default_chart_oct_est_easy",   y = 183, r = 120, g = 255, b = 135, get = function() return current.est_easy end},
				{id = "default_chart_oct_est_normal", y = 164, r = 110, g = 205, b = 255, get = function() return current.est_normal end},
				{id = "default_chart_oct_est_hard",   y = 145, r = 255, g = 115, b = 115, get = function() return current.est_hard end},
			}
			local est_multi_h = adj_text_h(22)
			for _, sp in ipairs(OCT_MULTI_EST_SPECS) do
				table.insert(parts.text, {
					id = sp.id,
					font = "font-default-commonparts-mgenplus-1c-bold",
					size = 20,
					align = 0,
					value = sp.get,
				})
				local draw_fn = function() return current.has_multi and sp.get() ~= "" end
				for _, off in ipairs(TEXT_OUTLINE_OFFSETS) do
					table.insert(parts.destination, {
						id = sp.id,
						op = {2},
						draw = draw_fn,
						dst = {{x = parts_position.x + 14 + off.dx, y = parts_position.y + sp.y + off.dy, w = 146, h = est_multi_h, r = 0, g = 0, b = 0, a = 255}},
					})
				end
				table.insert(parts.destination, {
					id = sp.id,
					op = {2},
					draw = draw_fn,
					dst = {{x = parts_position.x + 14, y = parts_position.y + sp.y, w = 146, h = est_multi_h, r = sp.r, g = sp.g, b = sp.b}},
				})
			end

			-- Bottom-left chart stats: AVE / PEAK / END density (notes/s) + T/N ratio (cached on selection change)
			local OCT_BL_SPECS = {
				{id = "default_chart_oct_ave_val",  y = 52, size = 13, h = adj_text_h(16), r = 205, g = 230, b = 250, get = function() return current.ave_str end},
				{id = "default_chart_oct_peak_val", y = 37, size = 13, h = adj_text_h(16), r = 255, g = 195, b = 195, get = function() return current.peak_str end},
				{id = "default_chart_oct_end_val",  y = 22, size = 13, h = adj_text_h(16), r = 255, g = 235, b = 175, get = function() return current.end_str end},
				{id = "default_chart_oct_tn_val",   y = 7,  size = 14, h = adj_text_h(17), r = 215, g = 240, b = 255, get = function() return current.tn_str end},
			}
			for _, sp in ipairs(OCT_BL_SPECS) do
				table.insert(parts.text, {
					id = sp.id,
					font = "font-default-commonparts-mgenplus-1c-bold",
					size = sp.size,
					align = 0,
					value = sp.get,
				})
				local bl_draw = function() return sp.get() ~= "" end
				for _, off in ipairs(TEXT_OUTLINE_OFFSETS) do
					table.insert(parts.destination, {
						id = sp.id,
						op = {2},
						draw = bl_draw,
						dst = {{x = parts_position.x + 12 + off.dx, y = parts_position.y + sp.y + off.dy, w = 130, h = sp.h, r = 0, g = 0, b = 0, a = 255}},
					})
				end
				table.insert(parts.destination, {
					id = sp.id,
					op = {2},
					draw = bl_draw,
					dst = {{x = parts_position.x + 12, y = parts_position.y + sp.y, w = 130, h = sp.h, r = sp.r, g = sp.g, b = sp.b}},
				})
			end
		end

	end

	return parts	
end

return {
	parts = parts,
	load_chart = load_chart,
}
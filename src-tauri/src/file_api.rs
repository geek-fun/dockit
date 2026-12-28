use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

#[cfg(any(target_os = "ios", test))]
fn fits_workspace_write(bytes: u64, blocks: u64, block_size: u64) -> bool {
    // Reserve one allocation block for metadata, including on empty creates.
    block_size != 0 && bytes.div_ceil(block_size) < blocks
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub fn ios_workspace_can_save(app: tauri::AppHandle, bytes: u64) -> Result<bool, ()> {
    use tauri::Manager;

    let root = app.path().app_data_dir().map_err(|_| ())?;
    let volume = rustix::fs::statfs(root).map_err(|_| ())?;
    Ok(fits_workspace_write(
        bytes,
        volume.f_bavail,
        u64::from(volume.f_bsize),
    ))
}

#[derive(Debug, serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileBatchResult {
    pub lines: Vec<String>,
    pub batch_number: usize,
    pub total_lines_estimate: usize,
    pub is_last_batch: bool,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfoResult {
    pub total_lines: usize,
    pub file_size_bytes: u64,
    pub estimated_batches: usize,
}

#[tauri::command]
pub async fn get_file_info(file_path: String) -> Result<FileInfoResult, String> {
    let path = Path::new(&file_path);

    if !path.exists() {
        return Err("File does not exist".to_string());
    }

    let file = File::open(path).map_err(|e| e.to_string())?;
    let file_size = file.metadata().map_err(|e| e.to_string())?.len();

    let reader = BufReader::new(file);
    let total_lines = reader.lines().count();

    let estimated_batches = if total_lines > 0 {
        (total_lines / 1000) + 1
    } else {
        0
    };

    Ok(FileInfoResult {
        total_lines,
        file_size_bytes: file_size,
        estimated_batches,
    })
}

#[tauri::command]
pub async fn read_file_batch(
    file_path: String,
    start_line: usize,
    batch_size: usize,
) -> Result<FileBatchResult, String> {
    let path = Path::new(&file_path);

    if !path.exists() {
        return Err("File does not exist".to_string());
    }

    let file = File::open(path).map_err(|e| e.to_string())?;
    let reader = BufReader::new(file);

    let lines: Vec<String> = reader
        .lines()
        .skip(start_line)
        .take(batch_size)
        .filter_map(|line| line.ok())
        .collect();

    let lines_count = lines.len();
    let is_last_batch = lines_count < batch_size;

    Ok(FileBatchResult {
        lines,
        batch_number: start_line / batch_size,
        total_lines_estimate: start_line + lines_count,
        is_last_batch,
    })
}

#[cfg(test)]
mod tests {
    use super::fits_workspace_write;

    #[test]
    fn workspace_write_rounds_up_and_leaves_room_for_metadata() {
        assert!(fits_workspace_write(0, 1, 4096));
        assert!(!fits_workspace_write(0, 0, 4096));
        assert!(fits_workspace_write(4096, 2, 4096));
        assert!(!fits_workspace_write(4097, 2, 4096));
        assert!(!fits_workspace_write(1, 1, 0));
        assert!(!fits_workspace_write(u64::MAX, u64::MAX, 1));
    }
}

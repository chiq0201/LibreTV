import { describe, expect, it } from 'vitest';
import { formatFileSize, isVideoFileName, toNetdiskResults } from './netdisk';

describe('isVideoFileName', () => {
  it('识别常见视频后缀，大小写无关', () => {
    expect(isVideoFileName('流浪地球2.mkv')).toBe(true);
    expect(isVideoFileName('Movie.MP4')).toBe(true);
    expect(isVideoFileName('剧集/第01集.ts')).toBe(true);
  });

  it('非视频/无后缀一律排除', () => {
    expect(isVideoFileName('说明.txt')).toBe(false);
    expect(isVideoFileName('字幕.ass')).toBe(false);
    expect(isVideoFileName('无后缀文件')).toBe(false);
  });
});

describe('formatFileSize', () => {
  it('按单位换算并保留一位小数', () => {
    expect(formatFileSize(0)).toBe('');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(5 * 1024 ** 3)).toBe('5.0 GB');
  });
});

describe('toNetdiskResults', () => {
  it('保留视频文件、丢弃目录与非视频，并带上体积文案', () => {
    const items = toNetdiskResults([
      { fs_id: 1, server_filename: '流浪地球2.2023.mkv', path: '/电影/流浪地球2.2023.mkv', size: 4 * 1024 ** 3 },
      { fs_id: 2, server_filename: '电影', path: '/电影', isdir: 1 },
      { fs_id: 3, server_filename: 'readme.txt', path: '/readme.txt', size: 12 },
      { fs_id: 4, server_filename: '', path: '/x.mp4' },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      fsId: '1',
      name: '流浪地球2.2023.mkv',
      path: '/电影/流浪地球2.2023.mkv',
      sizeLabel: '4.0 GB',
    });
  });

  it('按上限截断', () => {
    const files = Array.from({ length: 5 }, (_, i) => ({
      fs_id: i + 1,
      server_filename: `片${i}.mp4`,
      path: `/片${i}.mp4`,
    }));
    expect(toNetdiskResults(files, 2)).toHaveLength(2);
  });
});
